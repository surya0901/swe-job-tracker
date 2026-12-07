#!/usr/bin/env node
// Finds employer job boards we are not polling yet, from the apply links in
// the community new grad lists, and checks each one with a real request.
// Output: scripts/data/discovered-sources.json, read by scripts/companies.mjs.
// Run by .github/workflows/discover.yml once a day (GitHub's runners can
// reach employer sites; a local sandbox often cannot).
//
// The point: a company that has ever posted a new grad role on Workday,
// Oracle, Greenhouse, Lever, Ashby or SmartRecruiters gets polled directly,
// so its next posting is caught minutes after it goes live instead of when
// someone adds it to a list.

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchWithRetry, mapWithConcurrency } from './lib/fetchWithRetry.mjs'
import { COMMUNITY_LISTS } from './lib/adapters/community.mjs'
import { atsCandidateCompanies, workdayCandidateCompanies } from './companies.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'scripts/data/discovered-sources.json')

export const normName = (s) =>
  String(s).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '').replace(/(incorporated|inc|llc|corp|corporation|company|co|group|holdings|plc|ltd)$/, '')

const BAD_WORKDAY_SITE = /alumni|redeploy|internal|contractor|conversion|employee|referral|staffing|^jobs?_?board_?test/i

/** Apply URL -> source candidate, or null. */
export function sourceFromUrl(u) {
  let m
  if ((m = u.match(/https?:\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([A-Za-z0-9_.-]+)\//i)))
    return BAD_WORKDAY_SITE.test(m[3]) ? null : { adapter: 'workday', tenant: m[1].toLowerCase(), wd: m[2].toLowerCase(), site: m[3] }
  if ((m = u.match(/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_app\?for=)?([A-Za-z0-9_-]+)/i)) && !/^(embed|v1)$/.test(m[1]))
    return { adapter: 'greenhouse', token: m[1].toLowerCase() }
  if ((m = u.match(/jobs\.lever\.co\/([A-Za-z0-9_.-]+)/i))) return { adapter: 'lever', token: m[1].toLowerCase() }
  if ((m = u.match(/jobs\.ashbyhq\.com\/([^/?#]+)/i))) return { adapter: 'ashby', token: decodeURIComponent(m[1]) }
  if ((m = u.match(/https?:\/\/([a-z0-9-]+\.fa(?:\.[a-z0-9]+)?\.oraclecloud\.com)\/hcmUI\/CandidateExperience\/[a-z]{2}(?:-[A-Z]{2})?\/sites\/([A-Za-z0-9_]+)/i)))
    return { adapter: 'oracle', host: m[1].toLowerCase(), site: m[2] }
  if ((m = u.match(/(?:jobs|careers)\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/i)) && !/^(sr-jobs|oneclick-ui)$/i.test(m[1]))
    return { adapter: 'smartrecruiters', token: m[1] }
  return null
}

export const candidateKey = (c) => [c.adapter, c.token ?? c.tenant ?? c.host, c.site ?? ''].join('|').toLowerCase()

/** One cheap request proving the board answers with real data. */
async function verify(c) {
  try {
    let res
    if (c.adapter === 'workday') {
      res = await fetchWithRetry(`https://${c.tenant}.${c.wd}.myworkdayjobs.com/wday/cxs/${c.tenant}/${c.site}/jobs`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appliedFacets: {}, limit: 1, offset: 0, searchText: '' }), retries: 1,
      })
      if (!res.ok) return { ok: false, why: `HTTP ${res.status}` }
      const j = await res.json()
      return { ok: typeof j.total === 'number', total: j.total }
    }
    const url = {
      greenhouse: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(c.token)}/jobs`,
      lever: `https://api.lever.co/v0/postings/${encodeURIComponent(c.token)}?mode=json&limit=1`,
      ashby: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(c.token)}`,
      oracle: `https://${c.host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&finder=findReqs;siteNumber=${c.site},limit=1`,
      smartrecruiters: `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(c.token)}/postings?limit=1`,
    }[c.adapter]
    res = await fetchWithRetry(url, { retries: 1 })
    if (!res.ok) return { ok: false, why: `HTTP ${res.status}` }
    const j = await res.json()
    const total =
      c.adapter === 'greenhouse' ? j.jobs?.length : c.adapter === 'lever' ? j.length : c.adapter === 'ashby' ? j.jobs?.length
        : c.adapter === 'oracle' ? j.items?.[0]?.TotalJobsCount ?? j.items?.[0]?.requisitionList?.length : j.totalFound
    return { ok: total !== undefined && total !== null, total }
  } catch (err) {
    return { ok: false, why: String(err.message ?? err).slice(0, 80) }
  }
}

async function main() {
  const urls = [] // [companyName, url, postedSec]
  // Older cycles' lists too: every company that ever hired interns or new grads through a
  // board we can read gets polled directly, so its next role is caught before any list adds it.
  const RAWGH = 'https://raw.githubusercontent.com'
  const HISTORY = ['SimplifyJobs/Summer2026-Internships', 'SimplifyJobs/Summer2025-Internships', 'vanshb03/Summer2026-Internships', 'vanshb03/New-Grad-2026', 'cvrve/Summer2026-Internships']
    .map((r) => ({ label: `history ${r}`, kind: 'simplify', url: `${RAWGH}/${r}/dev/.github/scripts/listings.json`, fallback: `${RAWGH}/${r}/main/.github/scripts/listings.json` }))
  for (const list of [...COMMUNITY_LISTS, ...HISTORY]) {
    try {
      let res = await fetchWithRetry(list.url, { timeoutMs: 30000 })
      if (!res.ok && list.fallback) res = await fetchWithRetry(list.fallback, { timeoutMs: 30000 })
      const text = await res.text()
      if (list.kind === 'simplify') for (const x of JSON.parse(text)) urls.push([x.company_name, x.url, x.date_posted ?? 0, (x.locations ?? []).join('; ')])
      else for (const m of text.matchAll(/<strong>(.*?)<\/strong><\/a> \| [^|]*\| ([^|]*)\|.*href="([^"]+)"><img/g)) urls.push([m[1], m[3], Date.now() / 1000, m[2]])
      console.log(`${list.label}: ok`)
    } catch (err) {
      console.log(`${list.label}: failed ${err.message}`)
    }
  }
  // Also re-check what we found before, so a board stays in until it really stops answering.
  let previous = []
  try { previous = JSON.parse(await readFile(OUT, 'utf8')) } catch { /* first run */ }

  const curated = new Set([...atsCandidateCompanies, ...workdayCandidateCompanies].map((c) => normName(c[0])))
  const curatedKeys = new Set([...atsCandidateCompanies, ...workdayCandidateCompanies].flatMap((c) => c[2].map(candidateKey)))
  const byKey = new Map() // key -> { candidate, names: Map, latest }
  const NJ_RE = /\b(new jersey|NJ)\b|jersey city|newark|princeton|hoboken|iselin|piscataway|new brunswick|parsippany|morristown|basking ridge|holmdel|rahway|whippany|berkeley heights|secaucus|weehawken|florham park/i
  const add = (name, cand, posted, where = '', njBefore = false) => {
    if (!name || !cand) return
    const key = candidateKey(cand)
    if (curatedKeys.has(key)) return
    const e = byKey.get(key) ?? { candidate: cand, names: new Map(), latest: 0, nj: false }
    if (njBefore || NJ_RE.test(where)) e.nj = true
    e.names.set(name, (e.names.get(name) ?? 0) + 1)
    e.latest = Math.max(e.latest, posted)
    byKey.set(key, e)
  }
  for (const [name, url, posted, where] of urls) add(String(name).trim(), sourceFromUrl(url), posted, where)
  for (const p of previous) for (const c of p.candidates) add(p.name, c, p.latestPostingSec ?? 0, '', p.nj)

  const entries = [...byKey.values()]
    .map((e) => ({ ...e, name: [...e.names.entries()].sort((a, b) => b[1] - a[1])[0][0] }))
    .filter((e) => !curated.has(normName(e.name)))
  console.log(`Candidate boards: ${entries.length}`)

  const checked = await mapWithConcurrency(entries, 24, async (e) => ({ ...e, check: await verify(e.candidate) }))
  // Only a definite "this board does not exist" drops a board. Throttling (429),
  // server errors and timeouts say nothing about the board, so it stays in and
  // the collector retries it.
  const definitelyGone = (e) => !e.check.ok && /HTTP (400|401|403|404|410|422)/.test(e.check.why ?? '')
  const ok = checked.filter((e) => !definitelyGone(e))
  const live = checked.filter((e) => e.check.ok).length
  console.log(`Verified live: ${live}. Kept but unconfirmed (throttled or slow): ${ok.length - live}. Gone: ${checked.length - ok.length}`)
  const byKind = {}
  for (const e of ok) byKind[e.candidate.adapter] = (byKind[e.candidate.adapter] ?? 0) + 1
  console.log('By system:', JSON.stringify(byKind))

  // Group boards under one company name; the board with the most recent new grad posting is tried first.
  const companies = new Map()
  for (const e of ok.sort((a, b) => b.latest - a.latest)) {
    const k = normName(e.name)
    const c = companies.get(k) ?? { name: e.name, latestPostingSec: e.latest, nj: false, candidates: [] }
    c.nj = c.nj || e.nj
    c.candidates.push(e.candidate)
    companies.set(k, c)
  }
  // Several boards for one company (e.g. separate early careers site) are all polled, as separate entries.
  const out = []
  for (const c of companies.values()) {
    c.candidates.forEach((cand, i) => out.push({ name: i === 0 ? c.name : `${c.name} (${cand.site ?? cand.token ?? cand.host})`, latestPostingSec: c.latestPostingSec, ...(c.nj ? { nj: true } : {}), candidates: [cand] }))
  }
  out.sort((a, b) => a.name.localeCompare(b.name))
  await mkdir(path.dirname(OUT), { recursive: true })
  await writeFile(OUT, JSON.stringify(out, null, 1) + '\n')
  console.log(`Wrote ${out.length} sources for ${companies.size} companies to scripts/data/discovered-sources.json`)
  const dtcc = out.filter((x) => /dtcc/i.test(x.name))
  console.log('DTCC check:', JSON.stringify(dtcc))
}

if (import.meta.url === `file://${process.argv[1]}`) main()

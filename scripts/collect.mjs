#!/usr/bin/env node
// Real job collector. Run by GitHub Actions on a schedule (and manually via
// workflow_dispatch), and runnable locally with `node scripts/collect.mjs`.
//
// Reads scripts/companies.mjs (the researched company directory), calls the
// real Greenhouse/Lever/Ashby public APIs for candidate companies, filters
// to new-grad/rotational software roles, reconciles against the previously
// published dataset (so a posting isn't marked closed just because one
// fetch missed it), and writes public/data/{companies,jobs,collection-meta}.json.
//
// If a run fails badly (a source outage, network issue), the previously
// published jobs.json is left in place — see `shouldKeepPreviousDataset`.

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises'
import { gzipSync, gunzipSync } from 'node:zlib'
import { classifyEligibility } from './lib/eligibility.mjs'
import { enrichPostings } from './lib/enrich.mjs'
import { scoreFit } from './lib/fit.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { atsCandidateCompanies, workdayCandidateCompanies, discoveredCandidateCompanies, communityCompany, agentCompany, manualOnlyCompanies as manualCompanies } from './companies.mjs'
import { collectFromCandidate, slugify, sourceKey as sourceKeyOf } from './lib/sources.mjs'
import { mapWithConcurrency } from './lib/fetchWithRetry.mjs'
import { isTopCompany } from './bigCompanies.mjs'
import { normalizeJob, reconcileJobs, jobIdFor, shouldKeepPreviousDataset as computeShouldKeep } from './lib/reconcile.mjs'
import { legacySourceKey } from './lib/sourceKey.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DATA_DIR = path.join(ROOT, 'public', 'data')
const CONCURRENCY = 16
const WORKDAY_CONCURRENCY = 8

// `--shard i/N`: fetch only every Nth source and save the raw results (a parallel job in deploy.yml).
// `--from-shards DIR`: skip fetching, merge the shard results in DIR, then reconcile and publish.
const argValue = (flag) => {
  const i = process.argv.indexOf(flag)
  return i === -1 ? null : process.argv[i + 1]
}
const SHARD = (() => {
  const v = argValue('--shard')
  if (!v) return null
  const [index, count] = v.split('/').map(Number)
  if (!(count > 0 && index >= 0 && index < count)) throw new Error(`Bad --shard ${v}, expected i/N`)
  return { index, count }
})()
const SHARD_DIR = path.resolve(argValue('--shard-dir') ?? '.shards')
const FROM_SHARDS = argValue('--from-shards') ? path.resolve(argValue('--from-shards')) : null
const CLOSED_RETENTION_DAYS = 30

// Curated companies first, then every board discovered from the community
// lists, then the community lists themselves as a safety net.
const allCandidateCompanies = [...atsCandidateCompanies, ...workdayCandidateCompanies, ...discoveredCandidateCompanies, communityCompany, agentCompany]

// Normalized apply URL, to drop a community-list copy of a job we already have from the employer.
const urlKey = (u) => String(u ?? '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/(apply|application)\/?$/, '').replace(/\/$/, '')
// Core title: lists word the same job differently ("New Grad 2027: X" vs "X - 2027 EDGE Program").
const coreTitle = (t) => String(t).toLowerCase().replace(/^new grad( 20\d\d)?:\s*/, '').split(/\s[-–|]\s|[([]/)[0].replace(/[^a-z0-9]/g, '')
const titleKey = (company, title) => `${String(company).toLowerCase().replace(/[^a-z0-9]/g, '')}|${coreTitle(title)}`

async function readJsonIfExists(filePath, fallback) {
  try {
    const raw = await readFile(filePath, 'utf-8')
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

// Distinguishes *why* a source failed so the Directory can show something
// more useful than a generic "failing" badge — a 404 (wrong guessed
// token) is a very different fix from a 429 (we're being rate limited
// and should just back off) or a 5xx (their service is down).
function categorizeFailure(errorText) {
  if (!errorText) return 'unknown'
  if (/ERR_TENANT_MIGRATED/.test(errorText)) return 'platform_migrated'
  if (/HTTP 404/.test(errorText)) return 'not_found'
  if (/HTTP 410/.test(errorText)) return 'platform_migrated'
  if (/HTTP 429/.test(errorText)) return 'rate_limited'
  if (/HTTP 5\d\d/.test(errorText)) return 'temporarily_unavailable'
  if (/abort|timeout/i.test(errorText)) return 'timeout'
  return 'unknown'
}

function buildManualCompanyRecord([name, industry, careersUrl, programName]) {
  return {
    companyId: slugify(name),
    name,
    industry,
    status: 'manual_verification_needed',
    isTopCompany: isTopCompany(name),
    careersUrl,
    programName,
    source: null,
    error: null,
  }
}

async function main() {
  const startedAt = new Date().toISOString()
  const nowIso = startedAt

  const previousJobsRaw = await readJsonIfExists(path.join(DATA_DIR, 'jobs.json'), [])
  // One-time migration: Oracle/Eightfold ids used to read "adapter:undefined:123".
  const sourceByCompanyId = new Map(allCandidateCompanies.map((c) => [slugify(c[0]), c[2][0]]))
  const previousJobs = previousJobsRaw.map((j) => {
    const src = sourceByCompanyId.get(j.companyId)
    if (!src || !j.id.includes(':undefined:') || legacySourceKey(src) !== undefined) return j
    // (Oracle/Eightfold only: their legacy key was undefined.)
    return { ...j, id: jobIdFor(src, j.id.split(':undefined:')[1]) }
  })
  const previousMeta = await readJsonIfExists(path.join(DATA_DIR, 'collection-meta.json'), {
    history: [],
  })
  // Full posting text from the last run, so roles whose detail we skip are still
  // classified on the whole posting (requirements often sit past the first 1,500 characters).
  let savedPostings = {}
  try { savedPostings = JSON.parse(gunzipSync(await readFile(path.join(DATA_DIR, 'postings.json.gz'))).toString('utf8')) } catch { /* first run */ }
  // Text the backfill workflow fetched (scripts/backfillPostings.mjs) fills in roles that have none yet.
  try {
    const extra = JSON.parse(gunzipSync(await readFile(path.join(DATA_DIR, 'postings-extra.json.gz'))).toString('utf8'))
    for (const [id, t] of Object.entries(extra)) if (typeof t === 'string' && t.length > (savedPostings[id]?.length ?? 0)) savedPostings[id] = t
  } catch { /* no backfill yet */ }
  const previousById = new Map(previousJobs.map((j) => [j.id, savedPostings[j.id] && savedPostings[j.id].length > (j.description?.length ?? 0) ? { ...j, description: savedPostings[j.id] } : j]))

  // Time budget: 3,900 boards behind Workday's rate limit took over an hour, and
  // the site only updates when a run ends. So each run checks the important
  // sources first (hand-picked, community lists, big companies, NJ employers,
  // boards that posted in the last 30 days), then as many of the rest as fit,
  // starting from a different third each run. Unchecked companies keep their
  // previous jobs untouched; nothing is closed for not being checked.
  const budgetMs = Number(process.env.COLLECT_BUDGET_MINUTES || 25) * 60000
  const deadline = Date.now() + budgetMs
  const isHot = ([name, , cands]) => {
    const c = cands[0] ?? {}
    return !c.discovered || isTopCompany(name) || c.nj || Date.now() / 1000 - (c.latestPostingSec ?? 0) < 30 * 86400
  }
  const hot = allCandidateCompanies.filter(isHot)
  const cold = allCandidateCompanies.filter((c) => !isHot(c))
  const shift = Math.floor(Date.now() / (2 * 3600000)) % 3
  const coldOrdered = [...cold.slice(Math.floor((cold.length * shift) / 3)), ...cold.slice(0, Math.floor((cold.length * shift) / 3))]
  // Community lists and scout finds go first: they are a single fast request each and carry the freshest roles.
  const first = (c) => c === communityCompany || c === agentCompany
  const ordered = [...hot.filter(first), ...hot.filter((c) => !first(c)), ...coldOrdered]
  // Hard stop 3 minutes after the budget: a board still loading then is left for the next run.
  const hardStop = deadline + 3 * 60000
  // Source job ids we already have a description for, per source, so Workday skips those detail requests.
  const knownBySource = new Map()
  for (const j of previousJobs) {
    if (!j.description || j.status === 'closed') continue
    const k = j.id.slice(0, j.id.indexOf(':', j.id.indexOf(':') + 1) + 1)
    if (!knownBySource.has(k)) knownBySource.set(k, new Set())
    knownBySource.get(k).add(j.id.slice(k.length))
  }
  const knownIdsFor = (cand) => knownBySource.get(`${cand.adapter}:${sourceKeyOf(cand)}:`) ?? null
  const notChecked_ = (company) => ({ companyId: slugify(company[0]), name: company[0], status: 'not_checked' })
  const fetchOne = (company) =>
    Date.now() > deadline
      ? notChecked_(company)
      : Promise.race([collectFromCandidate(company, { knownIdsFor }), new Promise((r) => setTimeout(() => r(notChecked_(company)), Math.max(0, hardStop - Date.now())).unref?.())])

  let allResults
  if (FROM_SHARDS) {
    // Publish step: the boards were fetched by the parallel shard jobs. Any company
    // a shard didn't report (say that shard's job failed) counts as not checked this run.
    allResults = []
    for (const f of (await readdir(FROM_SHARDS)).filter((n) => n.endsWith('.json.gz'))) {
      allResults.push(...JSON.parse(gunzipSync(await readFile(path.join(FROM_SHARDS, f))).toString('utf8')))
    }
    const reported = new Set(allResults.map((r) => r.companyId))
    for (const c of ordered) if (!reported.has(slugify(c[0]))) allResults.push(notChecked_(c))
  } else {
    // With --shard i/N this job fetches every Nth source only (each GitHub runner has its
    // own IP, so N shards also get N times Workday's per-IP rate limit).
    const mine = SHARD ? ordered.filter((_, i) => i % SHARD.count === SHARD.index) : ordered
    // Workday boards sit behind one small per-IP request pool. In their own lane they
    // can't hold up the fast Greenhouse/Lever/Ashby/SmartRecruiters boards.
    const isSlow = (c) => (c[2][0] ?? {}).adapter === 'workday'
    const [fast, slow] = await Promise.all([
      mapWithConcurrency(mine.filter((c) => !isSlow(c)), CONCURRENCY, fetchOne),
      mapWithConcurrency(mine.filter(isSlow), WORKDAY_CONCURRENCY, fetchOne),
    ])
    allResults = [...fast, ...slow]
    if (SHARD) {
      const done = allResults.filter((r) => r.status !== 'not_checked').length
      console.log(`Shard ${SHARD.index + 1}/${SHARD.count}: checked ${done} of ${mine.length} sources.`)
      await mkdir(SHARD_DIR, { recursive: true })
      await writeFile(path.join(SHARD_DIR, `shard-${SHARD.index}.json.gz`), gzipSync(JSON.stringify(allResults)))
      return
    }
  }
  const notChecked = allResults.filter((r) => r.status === 'not_checked')
  const results = allResults.filter((r) => r.status !== 'not_checked')
  console.log(`Checked ${results.length} of ${ordered.length} sources (${hot.length} priority); ${notChecked.length} left for the next runs.`)

  const connected = results.filter((r) => r.status === 'connected')
  const failing = results.filter((r) => r.status === 'source_failing')

  const freshJobs = []

  for (const result of connected) {
    for (const raw of result.rawJobs) {
      if (!raw.title) continue
      // Eligibility (title + description, required-vs-preferred years,
      // program classification) decides inclusion — see
      // scripts/lib/eligibility.mjs. Only a hard exclusion (non-software
      // title, internship/co-op, seniority signal, 3+ required years)
      // drops a posting; everything else is published with its category
      // and evidence so the UI can show why.
      const job = normalizeJob({
        company: result,
        source: result.source,
        raw,
        nowIso,
        previousById,
      })
      if (job.eligibility === 'excluded') continue
      freshJobs.push(job)
    }
  }

  // Drop community-list copies of jobs we already fetched from the employer directly.
  // A direct job that also shows up on a community list is marked, so the UI can
  // point out roles most students never see (found only on the employer's board).
  const direct = freshJobs.filter((j) => j.sourceAdapter !== 'community' && j.sourceAdapter !== 'agent')
  const directUrls = new Map(direct.map((j) => [urlKey(j.applyUrl), j]))
  const directTitles = new Map(direct.map((j) => [titleKey(j.companyName, j.title), j]))
  for (const j of direct) j.onCommunityLists = false
  // An agent find we also crawl directly is the same job: keep the crawled copy.
  for (let i = freshJobs.length - 1; i >= 0; i--) {
    const j = freshJobs[i]
    if (j.sourceAdapter === 'agent' && (directUrls.has(urlKey(j.applyUrl)) || directTitles.has(titleKey(j.companyName, j.title)))) freshJobs.splice(i, 1)
  }
  const agentFinds = freshJobs.filter((j) => j.sourceAdapter === 'agent')
  for (const j of agentFinds) j.onCommunityLists = false
  for (let i = freshJobs.length - 1; i >= 0; i--) {
    const j = freshJobs[i]
    if (j.sourceAdapter !== 'community') continue
    const agentTwin = agentFinds.find((a) => urlKey(a.applyUrl) === urlKey(j.applyUrl) || titleKey(a.companyName, a.title) === titleKey(j.companyName, j.title))
    if (agentTwin) {
      agentTwin.onCommunityLists = true
      freshJobs.splice(i, 1)
      continue
    }
    const twin = directUrls.get(urlKey(j.applyUrl)) ?? directTitles.get(titleKey(j.companyName, j.title))
    if (twin) {
      twin.onCommunityLists = true
      // The list's "date added" is a fair posted date when the employer's board gives none.
      if (!twin.postedAt && j.postedAt) { twin.postedAt = j.postedAt; twin.postedAtProvenance = j.postedAtProvenance }
      freshJobs.splice(i, 1)
    }
  }
  // And copies of one job across several community lists (lists are in priority order, first wins).
  const seenCommunity = new Set()
  for (let i = 0; i < freshJobs.length; i++) {
    const j = freshJobs[i]
    if (j.sourceAdapter !== 'community') continue
    const k = titleKey(j.companyName, j.title) + '|' + String(j.location).toLowerCase().slice(0, 40)
    if (seenCommunity.has(k) || seenCommunity.has(urlKey(j.applyUrl))) {
      freshJobs.splice(i--, 1)
      continue
    }
    seenCommunity.add(k)
    seenCommunity.add(urlKey(j.applyUrl))
  }

  // Reconcile: for companies whose source succeeded this run, any
  // previously-open job not seen again gets a miss counted rather than
  // being deleted outright — only closed after 3 consecutive clean misses.
  // Companies whose source failed this run are left entirely untouched
  // (we never close a job because a *request* failed).
  // Only companies whose source coverage was COMPLETE this run are
  // eligible to close a previously-seen posting that didn't reappear — a
  // company we only partially checked (hit a pagination/detail cap, or a
  // later page failed) must not have its unseen-but-real postings marked
  // closed just because we didn't look far enough this run.
  const fullyCoveredCompanyIds = new Set(connected.filter((r) => r.coverageComplete !== false).map((r) => r.companyId))
  const reconciled = reconcileJobs({ freshJobs, previousJobs, succeededCompanyIds: fullyCoveredCompanyIds, nowIso })

  const openJobCount = reconciled.filter((j) => j.status === 'open').length
  const previousOpenCount = previousJobs.filter((j) => j.status === 'open').length

  // Guardrail: if every single source failed, or open postings collapsed
  // to near-zero from a healthy previous run, don't publish — keep the
  // last good dataset and just record the failure in history.
  const allSourcesFailed = connected.length === 0 && allCandidateCompanies.length > 0
  const shouldKeepPreviousDataset = computeShouldKeep({
    connectedCount: connected.length,
    attemptedCount: allCandidateCompanies.length,
    previousOpenCount,
    freshOpenCount: openJobCount,
  })

  const retentionCutoff = Date.now() - CLOSED_RETENTION_DAYS * 86400000
  const finalJobs = (shouldKeepPreviousDataset ? previousJobs : reconciled).filter(
    (j) => j.status !== 'closed' || Date.parse(j.lastCheckedAt ?? j.lastSeenAt ?? 0) > retentionCutoff,
  )

  const manualRecords = manualCompanies.map(buildManualCompanyRecord)
  const connectedRecords = connected.map((r) => ({
    companyId: r.companyId,
    name: r.name,
    industry: r.industry,
    status: r.status,
    isTopCompany: isTopCompany(r.name),
    discovered: Boolean(r.source?.discovered),
    source: r.source,
    careersUrl: null,
    programName: null,
    coverageComplete: r.coverageComplete !== false,
    coverageStats: r.coverageStats ?? null,
  }))
  const failingRecords = failing.map((r) => ({
    companyId: r.companyId,
    name: r.name,
    industry: r.industry,
    status: r.status,
    isTopCompany: isTopCompany(r.name),
    source: null,
    careersUrl: null,
    programName: null,
    error: r.error,
    failureCategory: categorizeFailure(r.error),
  }))

  // Companies not reached this run keep their last known record.
  const previousCompanies = new Map((await readJsonIfExists(path.join(DATA_DIR, 'companies.json'), [])).map((c) => [c.companyId, c]))
  const carriedRecords = notChecked.map((r) => previousCompanies.get(r.companyId)).filter(Boolean)
  const companies = [...connectedRecords, ...failingRecords, ...carriedRecords, ...manualRecords]

  const finishedAt = new Date().toISOString()
  const runSummary = {
    startedAt,
    finishedAt,
    published: !shouldKeepPreviousDataset,
    skippedReason: shouldKeepPreviousDataset
      ? allSourcesFailed
        ? 'all_sources_failed'
        : 'catastrophic_drop_guardrail'
      : null,
    companiesAttempted: allCandidateCompanies.length,
    companiesConnected: connected.length,
    companiesFailing: failing.length,
    manualCompanies: manualCompanies.length,
    openJobsThisRun: openJobCount,
    sources: results.map((r) => ({
      companyId: r.companyId,
      name: r.name,
      status: r.status,
      attempts: r.attempts,
      error: r.error,
    })),
  }

  // Per-source detail is only kept for the latest run; older runs keep their totals.
  const history = [runSummary, ...(previousMeta.history ?? []).map(({ sources: _sources, ...rest }) => rest)].slice(0, 100)

  const meta = {
    lastRunAt: finishedAt,
    lastSuccessAt: shouldKeepPreviousDataset ? (previousMeta.lastSuccessAt ?? null) : finishedAt,
    lastRunPublished: !shouldKeepPreviousDataset,
    counts: {
      totalCompanies: companies.length,
      connectedCompanies: connected.length,
      fullyCheckedCompanies: connectedRecords.filter((c) => c.coverageComplete).length,
      partiallyCheckedCompanies: connectedRecords.filter((c) => !c.coverageComplete).length,
      manualCompanies: manualCompanies.length,
      failingCompanies: failing.length,
      // "Open" = the posting itself is live per its source. Eligibility
      // (below) is a separate axis — an open posting can still be an
      // uncertain or excluded match.
      openJobs: finalJobs.filter((j) => j.status === 'open').length,
      closedJobs: finalJobs.filter((j) => j.status === 'closed').length,
      supportedEarlyCareerJobs: finalJobs.filter(
        (j) => j.status === 'open' && ['rotational_tdp', 'explicit_new_grad', 'entry_level'].includes(j.eligibility),
      ).length,
      uncertainJobs: finalJobs.filter((j) => j.status === 'open' && j.eligibility === 'possibly_eligible').length,
      softwareRotationalJobs: finalJobs.filter(
        (j) => j.status === 'open' && j.eligibility === 'rotational_tdp' && j.softwareRelevance === 'confirmed',
      ).length,
    },
    history,
  }

  await mkdir(DATA_DIR, { recursive: true })
  await writeFile(path.join(DATA_DIR, 'companies.json'), JSON.stringify(companies, null, 2))
  // Read the full posting for list roles that link to an employer job board (bounded, 4 minutes max).
  try {
    let misses = {}
    try { misses = JSON.parse(await readFile(path.join(DATA_DIR, 'posting-misses.json'), 'utf8')) } catch { /* first run */ }
    const r = await Promise.race([enrichPostings(finalJobs, savedPostings, { misses }), new Promise((res) => setTimeout(() => res({ timedOut: true }), 12 * 60 * 1000))])
    console.log('Posting text for list roles:', JSON.stringify(r))
    const open = new Set(finalJobs.filter((j) => j.status === 'open').map((j) => j.id))
    for (const id of Object.keys(misses)) if (!open.has(id)) delete misses[id]
    await writeFile(path.join(DATA_DIR, 'posting-misses.json'), JSON.stringify(misses))
  } catch (e) { console.log('Posting enrichment failed:', e.message) }

  // Roles carried over without a fresh fetch are re-checked against their saved posting, so a
  // newly added rule (like 2+ required years) applies to them too.
  for (const j of finalJobs) {
    if (j.status !== 'open' || j.eligibility === 'excluded' || j.fullDescription) continue
    const text = savedPostings[j.id]
    if (!text || text.length <= (j.description?.length ?? 0)) continue
    const e = classifyEligibility({ title: j.title, description: text })
    if (e.category === 'excluded') { j.eligibility = 'excluded'; j.eligibilityEvidence = e.evidence; j.eligibilityExcerpts = e.excerpts }
  }

  // Full posting text for open early career roles, gzipped and kept apart from jobs.json.
  // Roles not re-fetched this run keep the text from the previous file.
  const postingsPath = path.join(DATA_DIR, 'postings.json.gz')
  let previousPostings = {}
  try { previousPostings = JSON.parse(gunzipSync(await readFile(postingsPath)).toString('utf8')) } catch { /* first run */ }
  const postings = {}
  for (const j of finalJobs) {
    if (j.status !== 'open' || j.eligibility === 'excluded') continue
    const text = j.fullDescription || savedPostings[j.id] || previousPostings[j.id] || j.description || ''
    if (text.length >= 200) postings[j.id] = text
    // With the full posting in hand, re-check the experience rule (some sources only give a summary).
    if (text.length >= 400 && j.eligibility !== 'excluded') {
      const e = classifyEligibility({ title: j.title, description: text })
      if (e.category === 'excluded') { j.eligibility = 'excluded'; j.eligibilityEvidence = e.evidence; j.eligibilityExcerpts = e.excerpts; delete j.fit; continue }
    }
    // Estimated ATS match against Surya's profile (scripts/data/profile.json). Unscored without text.
    const fit = scoreFit({ title: j.title, text })
    if (fit) j.fit = fit
    else delete j.fit
  }
  const scored = finalJobs.filter((j) => j.fit)
  console.log(`Match scores: ${scored.length} open roles scored, ${scored.filter((j) => j.fit.score >= 80).length} at 80 or more`)
  await writeFile(postingsPath, gzipSync(JSON.stringify(postings), { level: 9 }))
  // eslint-disable-next-line no-unused-vars
  // GitHub refuses files over 100 MB, and jobs.json passed that on Dec 17 (every push failed after).
  // Full posting text already lives in postings.json.gz, so jobs.json keeps only a short description,
  // closed roles keep only what is needed to recognise them, and roles closed over 30 days ago are dropped.
  const closedCutoff = new Date(Date.now() - 30 * 86_400_000).toISOString()
  const slim = finalJobs
    .filter((j) => j.status !== 'closed' || (j.lastSeenAt ?? j.lastCheckedAt ?? '') >= closedCutoff)
    .map(({ fullDescription, ...j }) => {
      if (j.status === 'closed') {
        const { description, eligibilityEvidence, eligibilityExcerpts, fit, ...rest } = j
        return rest
      }
      // Excluded roles keep more text so the years-of-experience evidence survives the next run.
      const cap = j.eligibility === 'excluded' ? 4000 : 400
      return j.description && j.description.length > cap ? { ...j, description: j.description.slice(0, cap) } : j
    })
  let body = JSON.stringify(slim)
  // Safety net as the crawl keeps growing: stay well under GitHub's limit.
  if (body.length > 90e6) body = JSON.stringify(slim.map(({ description, eligibilityEvidence, ...j }) => j))
  console.log(`jobs.json: ${slim.length} roles, ${(body.length / 1e6).toFixed(1)} MB`)
  await writeFile(path.join(DATA_DIR, 'jobs.json'), body)
  await writeFile(path.join(DATA_DIR, 'collection-meta.json'), JSON.stringify(meta, null, 2))

  console.log(`Collection run finished at ${finishedAt}`)
  console.log(`  Companies attempted (ATS): ${allCandidateCompanies.length}`)
  console.log(`  Connected: ${connected.length}`)
  console.log(`  Failing: ${failing.length}`)
  console.log(`  Manual-directory companies: ${manualCompanies.length}`)
  console.log(`  Open jobs published: ${meta.counts.openJobs}`)
  console.log(`  Dataset published this run: ${!shouldKeepPreviousDataset}`)
  if (shouldKeepPreviousDataset) {
    console.log(`  Reason kept previous dataset: ${runSummary.skippedReason}`)
  }
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((err) => {
  console.error('Collector crashed:', err)
  process.exitCode = 1
})

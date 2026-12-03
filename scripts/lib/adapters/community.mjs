import { fetchWithRetry } from '../fetchWithRetry.mjs'

// Community-maintained new grad lists on GitHub. These are crowdsourced and
// usually a few hours to days behind the employer's own posting, so they are
// a safety net for employers we do not poll directly, not the primary source.
// Every role on these lists is a new grad role by construction.
const RAW = 'https://raw.githubusercontent.com'
export const COMMUNITY_LISTS = [
  { id: 'simplify', label: 'SimplifyJobs New-Grad-Positions', kind: 'simplify', url: `${RAW}/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json`, fallback: `${RAW}/SimplifyJobs/New-Grad-Positions/main/.github/scripts/listings.json` },
  { id: 'vansh', label: 'vanshb03 New-Grad-2027', kind: 'simplify', url: `${RAW}/vanshb03/New-Grad-2027/dev/.github/scripts/listings.json`, fallback: `${RAW}/vanshb03/New-Grad-2027/main/.github/scripts/listings.json` },
  { id: 'speedy-swe', label: 'speedyapply 2027 SWE', kind: 'markdown', url: `${RAW}/speedyapply/2027-SWE-College-Jobs/main/NEW_GRAD_USA.md` },
  { id: 'speedy-ai', label: 'speedyapply 2027 AI', kind: 'markdown', url: `${RAW}/speedyapply/2027-AI-College-Jobs/main/NEW_GRAD_USA.md` },
  // Internship lists
  { id: 'simplify-intern', label: 'SimplifyJobs Summer2027-Internships', kind: 'simplify', intern: true, url: `${RAW}/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json` },
  { id: 'vansh-intern', label: 'vanshb03 Summer2027-Internships', kind: 'simplify', intern: true, url: `${RAW}/vanshb03/Summer2027-Internships/dev/.github/scripts/listings.json` },
  { id: 'speedy-swe-intern', label: 'speedyapply 2027 SWE internships', kind: 'markdown', intern: true, url: `${RAW}/speedyapply/2027-SWE-College-Jobs/main/README.md` },
  { id: 'speedy-ai-intern', label: 'speedyapply 2027 AI internships', kind: 'markdown', intern: true, url: `${RAW}/speedyapply/2027-AI-College-Jobs/main/README.md` },
  // More GitHub lists (Dec 2026): each updated within hours.
  { id: 'cvrve', label: 'cvrve New-Grad', kind: 'simplify', url: `${RAW}/cvrve/New-Grad/dev/.github/scripts/listings.json` },
  { id: 'zapply-swe', label: 'zapplyjobs New Grad SWE', kind: 'markdown', url: `${RAW}/zapplyjobs/New-Grad-Software-Engineering-Positions/main/README.md` },
  { id: 'zapply-ng', label: 'zapplyjobs New Grad Jobs 2027', kind: 'markdown', url: `${RAW}/zapplyjobs/New-Grad-Jobs-2027/main/README.md` },
  { id: 'zapply-intern', label: 'zapplyjobs Internships 2027', kind: 'markdown', intern: true, url: `${RAW}/zapplyjobs/Internships-2027/main/README.md` },
  { id: 'jobright-swe', label: 'jobright New Grad SWE', kind: 'markdown', url: `${RAW}/jobright-ai/2026-Software-Engineer-New-Grad/master/README.md` },
  { id: 'jobright-intern', label: 'jobright SWE Internships', kind: 'markdown', intern: true, url: `${RAW}/jobright-ai/2026-Software-Engineer-Internship/master/README.md` },
]

async function getText(list) {
  let res = await fetchWithRetry(list.url, { timeoutMs: 30000 })
  if (!res.ok && list.fallback) res = await fetchWithRetry(list.fallback, { timeoutMs: 30000 })
  if (!res.ok) throw new Error(`${list.label}: HTTP ${res.status}`)
  return res.text()
}

const MAX_AGE_DAYS = 120

export function parseSimplify(text, list, now = Date.now()) {
  const data = JSON.parse(text)
  return data
    .filter((x) => x.active && x.is_visible !== false && x.url)
    .filter((x) => !x.date_posted || now / 1000 - x.date_posted < MAX_AGE_DAYS * 86400)
    .map((x) => ({
      sourceJobId: `${list.id}-${x.id}`,
      companyName: String(x.company_name ?? '').trim(),
      title: String(x.title ?? '').trim(),
      location: (x.locations ?? []).join('; '),
      applyUrl: x.url,
      sourceUrl: x.url,
      description: x.category ? `Category: ${x.category}` : '',
      postedAt: x.date_posted ? new Date(x.date_posted * 1000).toISOString() : null,
      postedAtProvenance: x.date_posted ? 'community_list_added' : 'unavailable',
      sourceUpdatedAt: x.date_updated ? new Date(x.date_updated * 1000).toISOString() : null,
      department: x.category ?? '',
      newGradListed: !list.intern,
      internListed: Boolean(list.intern),
      listedOn: list.label,
    }))
}

const AGE_UNITS = { m: 1 / 1440, min: 1 / 1440, h: 1 / 24, d: 1, w: 7, mo: 30, y: 365 }
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 }
const strip = (c) => c.replace(/<br\s*\/?>/g, '; ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').replace(/\*\*/g, '').replace(/[🔒🛂🇺🇸🎓🔥✅❌]/gu, '').trim()

/** Days since posted, from "5m", "3d", "2w", "1mo" or "Dec 02". */
function ageDays(text, now) {
  const t = text.trim().toLowerCase()
  const rel = t.match(/^(\d+)\s*(min|mo|m|h|d|w|y)\b/)
  if (rel) return Number(rel[1]) * AGE_UNITS[rel[2]]
  const abs = t.match(/^([a-z]{3})\w*\s+(\d{1,2})/)
  if (abs && abs[1] in MONTHS) {
    const d = new Date(now); const y = d.getUTCFullYear()
    let when = Date.UTC(y, MONTHS[abs[1]], Number(abs[2]))
    if (when > now + 86400000) when = Date.UTC(y - 1, MONTHS[abs[1]], Number(abs[2]))
    return (now - when) / 86400000
  }
  return null
}

/** Any GitHub markdown job table: columns are found by their header names. */
export function parseMarkdownTable(text, list, now = Date.now()) {
  const out = []
  let cols = null
  let lastCompany = ''
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('|')) { cols = cols && line.trim() === '' ? cols : cols; continue }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
    const lower = cells.map((c) => strip(c).toLowerCase())
    if (lower.includes('company') && lower.some((c) => /^(role|position|job title|title)$/.test(c))) {
      cols = {
        company: lower.indexOf('company'),
        title: lower.findIndex((c) => /^(role|position|job title|title)$/.test(c)),
        location: lower.findIndex((c) => /location/.test(c)),
        age: lower.findIndex((c) => /^(age|posted|date posted|date)$/.test(c)),
      }
      continue
    }
    if (!cols || /^:?-{3,}/.test(cells[0])) continue
    let company = strip(cells[cols.company] ?? '')
    if (/^↳$/.test(company) || company === '') company = lastCompany
    else lastCompany = company
    const title = strip(cells[cols.title] ?? '')
    const hrefs = [...line.matchAll(/(?:href="|\]\()(https?:\/\/[^")\s]+)/g)].map((m) => m[1])
    // The apply link is the last link in the row (the company link comes first).
    const applyUrl = hrefs[hrefs.length - 1]
    if (!company || !title || !applyUrl || /🔒/u.test(line)) continue
    const days = cols.age >= 0 ? ageDays(strip(cells[cols.age] ?? ''), now) : null
    if (days != null && days > MAX_AGE_DAYS) continue
    out.push({
      sourceJobId: `${list.id}-${applyUrl}`,
      companyName: company,
      title,
      location: cols.location >= 0 ? strip(cells[cols.location] ?? '') : '',
      applyUrl,
      sourceUrl: applyUrl,
      description: '',
      postedAt: days != null ? new Date(now - days * 86400000).toISOString() : null,
      postedAtProvenance: days != null ? 'community_list_age_approx' : 'unavailable',
      sourceUpdatedAt: null,
      department: '',
      newGradListed: !list.intern,
      internListed: Boolean(list.intern),
      listedOn: list.label,
    })
  }
  return out
}

export async function fetchCommunityJobs({ lists = COMMUNITY_LISTS } = {}) {
  const jobs = []
  const errors = []
  for (const list of lists) {
    try {
      const text = await getText(list)
      jobs.push(...(list.kind === 'simplify' ? parseSimplify(text, list) : parseMarkdownTable(text, list)))
    } catch (err) {
      errors.push(String(err.message ?? err))
    }
  }
  if (jobs.length === 0) throw new Error(errors.join('; ') || 'no community listings')
  // A list that failed this run means we did not see everything, so nothing should be closed for missing.
  return { jobs, coverageComplete: errors.length === 0, errors }
}

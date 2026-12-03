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

const AGE_UNITS = { h: 1 / 24, d: 1, w: 7, mo: 30, y: 365 }
export function parseMarkdownTable(text, list, now = Date.now()) {
  const out = []
  for (const line of text.split('\n')) {
    // speedyapply READMEs link to the other files at the top; table rows start with '| <a'
    if (!line.startsWith('| <a') && !line.startsWith('| **')) continue
    const cells = line.split(' | ').map((c) => c.replace(/^\|\s*|\s*\|$/g, '').trim())
    if (cells.length < 4) continue
    const company = (cells[0].match(/<strong>(.*?)<\/strong>/)?.[1] ?? cells[0].replace(/<[^>]+>|\*\*/g, '')).trim()
    const title = cells[1].replace(/<[^>]+>/g, '').trim()
    const location = cells[2].replace(/<br\s*\/?>/g, '; ').replace(/<[^>]+>/g, '').trim()
    const hrefs = [...line.matchAll(/href="([^"]+)"/g)].map((m) => m[1])
    const applyUrl = hrefs[hrefs.length - 1]
    if (!applyUrl || hrefs.length < 2) continue
    const age = cells[cells.length - 1].match(/^(\d+)\s*(mo|h|d|w|y)/)
    const days = age ? Number(age[1]) * AGE_UNITS[age[2]] : null
    if (days != null && days > MAX_AGE_DAYS) continue
    out.push({
      sourceJobId: `${list.id}-${applyUrl}`,
      companyName: company,
      title,
      location,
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

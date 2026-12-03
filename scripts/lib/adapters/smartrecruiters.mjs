import { fetchWithRetry } from '../fetchWithRetry.mjs'

// SmartRecruiters' public Posting API (documented, no auth):
// https://developers.smartrecruiters.com/docs/posting-api
// The list gives title, location and releasedDate; descriptions need one
// request per posting, so these are classified on title only.
export async function fetchSmartRecruitersJobs({ token, maxPages = 5, pageSize = 100 }) {
  const jobs = []
  let coverageComplete = true
  for (let page = 0; page < maxPages; page++) {
    const res = await fetchWithRetry(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(token)}/postings?limit=${pageSize}&offset=${page * pageSize}`)
    if (!res.ok) {
      if (page === 0) throw new Error(`SmartRecruiters ${token}: HTTP ${res.status}`)
      coverageComplete = false
      break
    }
    const data = await res.json()
    const list = Array.isArray(data.content) ? data.content : []
    for (const p of list) {
      const loc = p.location ?? {}
      const location = loc.fullLocation ?? [loc.city, loc.region, loc.country?.toUpperCase()].filter(Boolean).join(', ') + (loc.remote ? ' (Remote)' : '')
      const url = `https://jobs.smartrecruiters.com/${encodeURIComponent(token)}/${p.id}`
      jobs.push({
        sourceJobId: String(p.id),
        title: p.name ?? '',
        location,
        structuredCountry: loc.country === 'us' ? 'United States' : null,
        applyUrl: url,
        sourceUrl: url,
        description: [p.department?.label, p.function?.label, p.experienceLevel?.label].filter(Boolean).join('\n'),
        postedAt: p.releasedDate ?? null,
        postedAtProvenance: p.releasedDate ? 'platform_published' : 'unavailable',
        sourceUpdatedAt: null,
        department: p.department?.label ?? '',
      })
    }
    if (list.length < pageSize || (data.totalFound != null && (page + 1) * pageSize >= data.totalFound)) break
    if (page === maxPages - 1) coverageComplete = false
  }
  return { jobs, coverageComplete }
}

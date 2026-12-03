import { fetchWithRetry } from '../fetchWithRetry.mjs'
import { htmlToText } from '../htmlText.mjs'
import { mapWithConcurrency } from '../fetchWithRetry.mjs'

// Greenhouse's public job-board API. Documented for embedding job boards on
// a company's own site — CORS-open, no auth required.
// https://developers.greenhouse.io/job-board.html
// `titleGate` (light mode, for big auto-discovered boards): list without
// descriptions, then fetch the description only for titles that could be a
// match. Much less data than content=true on a 500-job board.
export async function fetchGreenhouseJobs(boardToken, { titleGate = null, maxDetails = 40 } = {}) {
  if (titleGate) return fetchLight(boardToken, titleGate, maxDetails)
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(boardToken)}/jobs?content=true`
  const res = await fetchWithRetry(url)
  if (!res.ok) {
    throw new Error(`Greenhouse ${boardToken}: HTTP ${res.status}`)
  }
  const data = await res.json()
  const jobs = Array.isArray(data.jobs) ? data.jobs : []
  // Greenhouse's public job-board API does not expose a genuine "posted"
  // date — `updated_at` is a platform last-modified timestamp (bumped on
  // any edit, not just initial publish), so it must NOT be treated as
  // postedAt. We surface it only as sourceUpdatedAt.
  return { jobs: jobs.map((job) => ({
    sourceJobId: String(job.id),
    title: job.title ?? '',
    location: job.location?.name ?? '',
    applyUrl: job.absolute_url ?? '',
    sourceUrl: job.absolute_url ?? '',
    description: htmlToText(job.content),
    postedAt: null,
    postedAtProvenance: 'unavailable',
    sourceUpdatedAt: job.updated_at ?? null,
    department: job.departments?.[0]?.name ?? '',
  })), coverageComplete: true }
}

async function fetchLight(boardToken, titleGate, maxDetails) {
  const base = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(boardToken)}/jobs`
  const res = await fetchWithRetry(base)
  if (!res.ok) throw new Error(`Greenhouse ${boardToken}: HTTP ${res.status}`)
  const data = await res.json()
  const list = (Array.isArray(data.jobs) ? data.jobs : []).filter((j) => titleGate(j.title ?? ''))
  const withDetail = await mapWithConcurrency(list.slice(0, maxDetails), 4, async (job) => {
    try {
      const r = await fetchWithRetry(`${base}/${job.id}`, { retries: 1, timeoutMs: 10000 })
      return r.ok ? { ...job, content: (await r.json()).content } : job
    } catch {
      return job
    }
  })
  const jobs = [...withDetail, ...list.slice(maxDetails)]
  return {
    jobs: jobs.map((job) => ({
      sourceJobId: String(job.id),
      title: job.title ?? '',
      location: job.location?.name ?? '',
      applyUrl: job.absolute_url ?? '',
      sourceUrl: job.absolute_url ?? '',
      description: job.content ? htmlToText(job.content) : '',
      postedAt: null,
      postedAtProvenance: 'unavailable',
      sourceUpdatedAt: job.updated_at ?? null,
      department: job.departments?.[0]?.name ?? '',
    })),
    coverageComplete: true,
  }
}

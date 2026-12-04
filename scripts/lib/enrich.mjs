// The GitHub new grad lists give a title and a link but no description, so their roles
// could never be checked for "2+ years required". For links that point at an employer
// job board we can read (Workday, Greenhouse, Lever, Ashby, SmartRecruiters), fetch the
// posting text once and cache it in postings.json.gz. A bounded number per run.
import { fetchWithRetry, mapWithConcurrency } from './fetchWithRetry.mjs'
import { htmlToText } from './htmlText.mjs'

const json = async (url) => {
  const r = await fetchWithRetry(url, { timeoutMs: 10000, retries: 1, headers: { accept: 'application/json' } })
  return r.ok ? r.json() : null
}

/** Returns the posting text for a supported job board link, or null. */
export async function fetchPostingText(url) {
  let m
  // Workday: https://TENANT.wdN.myworkdayjobs.com/[en-US/]SITE/job/LOCATION/TITLE_ID
  if ((m = url.match(/^https?:\/\/([^./]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/?#]+)(\/job\/[^?#]+)/))) {
    const [, tenant, wd, site, path] = m
    const d = await json(`https://${tenant}.${wd}.myworkdayjobs.com/wday/cxs/${tenant}/${site}${path}`)
    return d?.jobPostingInfo?.jobDescription ? htmlToText(d.jobPostingInfo.jobDescription) : null
  }
  // Greenhouse: boards.greenhouse.io/TOKEN/jobs/ID or job-boards.greenhouse.io/TOKEN/jobs/ID or ?gh_jid=ID
  if ((m = url.match(/greenhouse\.io\/(?:embed\/job_app\?for=)?([^/?#&]+)\/jobs\/(\d+)/)) || (m = url.match(/greenhouse\.io\/embed\/job_app\?for=([^&]+)&token=(\d+)/))) {
    const d = await json(`https://boards-api.greenhouse.io/v1/boards/${m[1]}/jobs/${m[2]}`)
    return d?.content ? htmlToText(d.content) : null
  }
  // Lever: jobs.lever.co/COMPANY/UUID
  if ((m = url.match(/jobs\.lever\.co\/([^/?#]+)\/([0-9a-f-]{36})/))) {
    const d = await json(`https://api.lever.co/v0/postings/${m[1]}/${m[2]}`)
    if (!d) return null
    const lists = (d.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content ?? '')}`).join('\n')
    return [d.descriptionPlain ?? htmlToText(d.description ?? ''), lists, d.additionalPlain ?? ''].join('\n')
  }
  // Ashby: jobs.ashbyhq.com/COMPANY/UUID
  if ((m = url.match(/jobs\.ashbyhq\.com\/([^/?#]+)\/([0-9a-f-]{36})/))) {
    const d = await json(`https://api.ashbyhq.com/posting-api/job-board/${m[1]}?includeCompensation=false`)
    const job = d?.jobs?.find((j) => j.id === m[2])
    return job?.descriptionPlain ?? (job?.descriptionHtml ? htmlToText(job.descriptionHtml) : null)
  }
  // SmartRecruiters: jobs.smartrecruiters.com/COMPANY/ID-slug
  if ((m = url.match(/smartrecruiters\.com\/([^/?#]+)\/(\d{6,})/))) {
    const d = await json(`https://api.smartrecruiters.com/v1/companies/${m[1]}/postings/${m[2]}`)
    const s = d?.jobAd?.sections
    return s ? Object.values(s).map((x) => `${x.title ?? ''}\n${htmlToText(x.text ?? '')}`).join('\n') : null
  }
  return null
}

/** Fill in posting text for jobs that lack it. Newest first, at most `limit` fetches. */
export async function enrichPostings(jobs, saved, { limit = 400, concurrency = 6 } = {}) {
  const todo = jobs
    .filter((j) => j.status === 'open' && !j.fullDescription && !saved[j.id] && (j.description ?? '').length < 400 && /myworkdayjobs|greenhouse|lever\.co|ashbyhq|smartrecruiters/.test(j.applyUrl ?? ''))
    .sort((a, b) => String(b.firstSeenAt ?? '').localeCompare(String(a.firstSeenAt ?? '')))
    .slice(0, limit)
  let got = 0
  await mapWithConcurrency(todo, concurrency, async (j) => {
    try {
      const text = await fetchPostingText(j.applyUrl)
      if (text && text.length >= 200) { saved[j.id] = text.slice(0, 8000); got++ }
    } catch { /* skip this one */ }
  })
  return { tried: todo.length, got }
}

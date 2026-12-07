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
  // Oracle Recruiting Cloud: HOST/hcmUI/CandidateExperience/en/sites/SITE/job/ID
  if ((m = url.match(/^https?:\/\/([^/]+\.oraclecloud\.com)\/hcmUI\/CandidateExperience\/[a-z-]+\/sites\/([^/]+)\/job\/(\d+)/i))) {
    const [, host, site, id] = m
    const d = await json(`https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${id}%22,siteNumber=${site}`)
    const it = d?.items?.[0]
    return it ? htmlToText([it.ExternalDescriptionStr, it.ExternalResponsibilitiesStr, it.ExternalQualificationsStr].filter(Boolean).join('\n')) : null
  }
  // iCIMS: careers-X.icims.com/jobs/ID/slug/job — the posting body is served in an iframe view.
  if ((m = url.match(/^(https?:\/\/[^/]+\.icims\.com\/jobs\/\d+)/i))) {
    const r = await fetchWithRetry(`${m[1]}/job?in_iframe=1`, { timeoutMs: 10000, retries: 1 })
    if (!r.ok) return null
    const text = htmlToText(await r.text())
    const start = text.search(/overview|description|responsibilities|qualifications/i)
    return start >= 0 ? text.slice(start, start + 8000) : null
  }
  // SmartRecruiters: jobs.smartrecruiters.com/COMPANY/ID-slug
  if ((m = url.match(/smartrecruiters\.com\/([^/?#]+)\/(\d{6,})/))) {
    const d = await json(`https://api.smartrecruiters.com/v1/companies/${m[1]}/postings/${m[2]}`)
    const s = d?.jobAd?.sections
    return s ? Object.values(s).map((x) => `${x.title ?? ''}\n${htmlToText(x.text ?? '')}`).join('\n') : null
  }
  return null
}

const SHORT = /vansh\.nyc|zapply\.jobs|jobright\.ai|simplify\.jobs\/p|bit\.ly|lnkd\.in/
const SUPPORTED = /myworkdayjobs|greenhouse|lever\.co|ashbyhq|smartrecruiters|oraclecloud\.com\/hcmUI|icims\.com\/jobs/

/** Follow a list site's short link to the employer's real posting URL, when it redirects there. */
async function resolve(url) {
  if (!SHORT.test(url)) return url
  try {
    const r = await fetchWithRetry(url, { timeoutMs: 10000, retries: 0, redirect: 'follow' })
    if (r.url && !SHORT.test(r.url)) return r.url
    // Some list sites show a page with an Apply link instead of redirecting.
    const html = await r.text()
    const m = html.match(/https?:\/\/[^"'<>\s]+(?:myworkdayjobs\.com|greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|oraclecloud\.com\/hcmUI|icims\.com\/jobs)[^"'<>\s]*/)
    return m ? m[0].replace(/&amp;/g, '&') : url
  } catch { return url }
}

/**
 * Fill in posting text for jobs that lack it, at most `limit` per run. Direct employer job board
 * links go first (they almost always work), then list short links. A link that fails is not
 * retried for 3 days (misses), so dead links stop crowding out new ones.
 */
export async function enrichPostings(jobs, saved, { limit = 900, concurrency = 10, misses = {} } = {}) {
  const cutoff = new Date(Date.now() - 3 * 86400000).toISOString()
  const host = (u) => { try { return new URL(u).hostname.replace(/^[^.]+\.(?=wd\d+\.myworkdayjobs)/, '*.') } catch { return 'bad-url' } }
  const todo = jobs
    .filter((j) => j.status === 'open' && j.eligibility !== 'excluded' && !j.fullDescription && !saved[j.id] && (j.description ?? '').length < 400 && !(misses[j.id] > cutoff) && (SUPPORTED.test(j.applyUrl ?? '') || SHORT.test(j.applyUrl ?? '')))
    .sort((a, b) => Number(SHORT.test(a.applyUrl)) - Number(SHORT.test(b.applyUrl)) || Number(/myworkdayjobs/.test(a.applyUrl)) - Number(/myworkdayjobs/.test(b.applyUrl)) || String(b.firstSeenAt ?? '').localeCompare(String(a.firstSeenAt ?? '')))
    .slice(0, limit)
  let got = 0
  const stats = {}
  const bump = (k) => { stats[k] = (stats[k] ?? 0) + 1 }
  const samples = []
  await mapWithConcurrency(todo, concurrency, async (j) => {
    const now = new Date().toISOString()
    try {
      const url = await resolve(j.applyUrl)
      if (!SUPPORTED.test(url)) { bump(`unresolved ${host(j.applyUrl)}`); misses[j.id] = now; if (samples.length < 6) samples.push(`unresolved ${j.applyUrl}`); return }
      const text = await fetchPostingText(url)
      if (text && text.length >= 200) { saved[j.id] = text.slice(0, 8000); got++; bump(`ok ${host(url)}`); delete misses[j.id] }
      else { bump(`empty ${host(url)}`); misses[j.id] = now; if (samples.length < 6) samples.push(`empty ${url}`) }
    } catch (e) { bump(`error ${host(j.applyUrl)}`); misses[j.id] = now; if (samples.length < 6) samples.push(`error ${e.message} ${j.applyUrl}`) }
  })
  return { tried: todo.length, got, stats, samples }
}

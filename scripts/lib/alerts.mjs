// What counts as worth an instant alert: ANY company (not only the top tier),
// an open full-time role in software, AI/data, security or IT/tech ops that we
// are confident about, and a posting that actually signals early-career fit.
// "possibly_eligible" (tech role, no new-grad signal) is NOT alerted — it shows
// up on the site, but would make the alerts noisy.

import { isTopCompany } from '../bigCompanies.mjs'

const FAMILY_LABEL = { swe: 'Software', ai_data: 'AI / data', security: 'Security', tech_ops: 'IT / tech ops' }

export const ALERT_ELIGIBILITY = ['rotational_tdp', 'explicit_new_grad', 'entry_level', 'internship']

export function isAlertWorthy(job) {
  if (job.status && job.status !== 'open') return false
  if (!ALERT_ELIGIBILITY.includes(job.eligibility)) return false
  if (job.softwareRelevance !== 'confirmed') return false
  // "Entry level" inferred from a "0-2 years" sentence in the body is a
  // weak signal (it can be a stray requirement bullet); alert only when the
  // title itself says entry level. New-grad / rotational signals stand alone.
  if (job.eligibility === 'entry_level' && (job.eligibilityExcerpts?.length ?? 0) > 0) return false
  // International roles are skipped; unknown locations are kept (a missed
  // alert costs more than an extra email) and labelled as such.
  if (job.locationScope === 'International') return false
  return true
}

const ELIGIBILITY_LABEL = {
  rotational_tdp: 'Rotational / development program',
  explicit_new_grad: 'New grad',
  entry_level: 'Entry level',
  internship: 'Internship',
}

export function describeJob(job) {
  const family = FAMILY_LABEL[job.roleFamily] ?? 'Software'
  const posted = job.postedAt ? `posted ${job.postedAt.slice(0, 10)}` : 'posted date not published'
  const where = job.locationScope === 'Unknown' ? `${job.location} (location unclear)` : job.location
  return {
    line: `${job.isNJ ? '[NJ] ' : ''}${isTopCompany(job.companyName) ? '★ ' : ''}${job.companyName} — ${job.title}`,
    detail: `${family} · ${ELIGIBILITY_LABEL[job.eligibility] ?? job.eligibility} · ${where} · ${posted}`,
    url: job.applyUrl || job.sourceUrl,
  }
}

export function buildAlertMessage(jobsIn, { siteUrl } = {}) {
  // Two sections, each with New Jersey and big companies first, then newest.
  const rank = (j) => (j.priority ?? 0) * 10 + Number(isTopCompany(j.companyName))
  const sorted = [...jobsIn].sort((a, b) => rank(b) - rank(a) || String(b.postedAt ?? '').localeCompare(String(a.postedAt ?? '')))
  const sections = [
    ['Full-time and rotational programs', sorted.filter((j) => j.jobType !== 'internship')],
    ['Internships', sorted.filter((j) => j.jobType === 'internship')],
  ].filter(([, list]) => list.length)
  const jobs = sections.flatMap(([, list]) => list)
  const companies = [...new Set(jobs.map((j) => j.companyName))]
  const nj = jobs.filter((j) => j.isNJ).length
  const kinds = sections.map(([name, list]) => `${list.length} ${name === 'Internships' ? 'internship' : 'full-time'}${list.length > 1 && name === 'Internships' ? 's' : ''}`).join(', ')
  const subject =
    jobs.length === 1
      ? `${jobs[0].isNJ ? '[NJ] ' : ''}New ${jobs[0].jobType === 'internship' ? 'internship' : 'role'}: ${jobs[0].companyName} — ${jobs[0].title}`
      : `${nj ? `[${nj} in NJ] ` : ''}${kinds}: ${companies.slice(0, 3).join(', ')}${companies.length > 3 ? ' +' + (companies.length - 3) : ''}`
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
  const text = [
    ...sections.map(([name, list]) => `== ${name} ==\n\n` + list.map(describeJob).map((i) => `${i.line}\n  ${i.detail}\n  Apply: ${i.url}`).join('\n\n')),
    siteUrl ? `\nAll openings: ${siteUrl}` : '',
    '\nClassification is our own assessment from the posting text — read the requirements before applying.',
  ].filter(Boolean).join('\n\n')
  const html = `<div style="font:15px/1.5 Georgia,serif;color:#1c1a17;max-width:560px">${sections
    .map(
      ([name, list]) =>
        `<h3 style="font-size:15px;margin:18px 0 10px;color:#6b655b">${esc(name)}</h3>` +
        list
          .map(describeJob)
          .map((i) => `<p style="margin:0 0 18px"><strong style="font-size:16px">${esc(i.line)}</strong><br><span style="color:#6b655b">${esc(i.detail)}</span><br><a href="${esc(i.url)}" style="color:#7a2e1d">Apply →</a></p>`)
          .join(''),
    )
    .join('')}<p style="color:#6b655b;font-size:13px">Classification is our own assessment from the posting text — read the requirements before applying.${siteUrl ? ` <a href="${esc(siteUrl)}" style="color:#7a2e1d">All openings</a>` : ''}</p></div>`
  return { subject, text, html, firstUrl: describeJob(jobs[0]).url }
}

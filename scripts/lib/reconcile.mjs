// Pure reconciliation logic, extracted from collect.mjs so it's unit
// testable without hitting real network APIs.

import { detectProgramType } from './classifyJob.mjs'
import { classifyEligibility } from './eligibility.mjs'
import { isTopCompany } from '../bigCompanies.mjs'
import { detectCountry, detectLocationScope, detectWorkArrangement } from './geography.mjs'

import { sourceKey, legacySourceKey } from './sourceKey.mjs'

// Priority: New Jersey first (where you live), then big name companies, then NYC metro.
const NJ = /\b(new jersey|NJ)\b|jersey city|newark|princeton|hoboken|iselin|edison|piscataway|new brunswick|woodbridge|parsippany|morristown|basking ridge|warren|bridgewater|holmdel|red bank|rahway|summit|whippany|berkeley heights|mahwah|paramus|secaucus|weehawken|mount laurel|camden|trenton|somerset|plainsboro|florham park|murray hill/i
const NYC = /\bnew york\b|\bNYC\b|\bNY\b|brooklyn|manhattan|philadelphia|stamford|white plains/i
export function priorityOf(companyName, location) {
  const nj = NJ.test(location ?? '')
  const top = isTopCompany(companyName)
  return { isNJ: nj, priority: (nj ? 3 : 0) + (top ? 3 : 0) + (!nj && NYC.test(location ?? '') ? 1 : 0) }
}

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
// Stored descriptions are excerpts: the full text is one click away on the
// posting, and full text for every job made the published dataset too big.
const DESCRIPTION_LIMIT = 1500

export function jobIdFor(source, sourceJobId) {
  return `${source.adapter}:${sourceKey(source)}:${sourceJobId}`
}
export function legacyJobIdFor(source, sourceJobId) {
  return `${source.adapter}:${legacySourceKey(source)}:${sourceJobId}`
}

export function normalizeJob({ company, source, raw, nowIso, previousById }) {
  const id = jobIdFor(source, raw.sourceJobId)
  const previous = previousById.get(id) ?? previousById.get(legacyJobIdFor(source, raw.sourceJobId))
  // A posting whose detail we skipped (already known) keeps its previous description.
  if (!raw.description && previous?.description) raw = { ...raw, description: previous.description }
  const eligibility = classifyEligibility({ title: raw.title, description: raw.description })
  // Community lists only carry new grad roles, so "no signal in the title" means new grad here.
  if (raw.newGradListed && eligibility.category === 'possibly_eligible') {
    eligibility.category = 'explicit_new_grad'
    eligibility.reviewState = 'auto'
    eligibility.evidence = [`Listed as a new grad role on ${raw.listedOn ?? 'a community new grad list'}.`]
  }
  const companyName = raw.companyName || company.name
  if (raw.internListed && eligibility.category === 'possibly_eligible') {
    eligibility.category = 'internship'
    eligibility.reviewState = 'auto'
    eligibility.evidence = [`Listed as an internship on ${raw.listedOn ?? 'a community internship list'}.`]
  }
  return {
    ...priorityOf(companyName, raw.location),
    jobType: eligibility.category === 'internship' ? 'internship' : 'full_time',
    id,
    companyId: raw.companyName ? slug(raw.companyName) : company.companyId,
    // Which source run is responsible for this job (closing rules use it).
    sourceGroupId: company.companyId,
    companyName,
    industry: raw.companyName ? 'Community list' : company.industry,
    listedOn: raw.listedOn ?? null,
    title: raw.title,
    programType: detectProgramType(raw.title),
    location: raw.location || 'Not specified',
    country: detectCountry(raw.location, raw.structuredCountry),
    locationScope: detectLocationScope(raw.location, raw.structuredCountry),
    workArrangement: detectWorkArrangement(raw.location),
    applyUrl: raw.applyUrl,
    sourceUrl: raw.sourceUrl,
    sourceAdapter: source.adapter,
    description: raw.description && raw.description.length > DESCRIPTION_LIMIT ? raw.description.slice(0, DESCRIPTION_LIMIT) + '…' : raw.description,
    // Full posting text for this run only (written to postings.json.gz, not jobs.json), so
    // pyforge can tailor a resume against the whole posting.
    fullDescription: raw.description ? raw.description.slice(0, 8000) : '',
    // Posted date only ever comes from a source-documented "posted" or
    // "published" semantic (see each adapter's comments) — never a
    // last-modified/updated timestamp. If a fresh fetch doesn't carry
    // one, keep whatever we previously recorded; we never invent a
    // posted date, and "unknown" (null) is a valid, displayed value.
    postedAt: raw.postedAt ?? previous?.postedAt ?? null,
    postedAtProvenance: raw.postedAtProvenance ?? previous?.postedAtProvenance ?? 'unavailable',
    postedAtRawText: raw.postedAtRawText ?? previous?.postedAtRawText ?? null,
    // Platform "last updated" timestamp, when the source exposes one —
    // distinct from postedAt, never used as a substitute for it.
    sourceUpdatedAt: raw.sourceUpdatedAt ?? null,
    // Application deadline, when the source provides one. None of the
    // current adapters expose this — always null today, but the field
    // exists so a future source that does isn't a schema migration.
    closesAt: raw.closesAt ?? previous?.closesAt ?? null,
    firstSeenAt: previous?.firstSeenAt ?? previous?.discoveredAt ?? nowIso,
    lastSeenAt: nowIso,
    lastCheckedAt: nowIso,
    missCount: 0,
    status: 'open',
    verified: true,
    eligibility: eligibility.category,
    eligibilityEvidence: eligibility.evidence,
    eligibilityExcerpts: eligibility.excerpts,
    softwareRelevance: eligibility.softwareRelevance,
    reviewState: eligibility.reviewState,
    roleFamily: eligibility.roleFamily ?? null,
    isTopCompany: isTopCompany(companyName),
  }
}

/**
 * Merge this run's freshly-collected jobs with the previously published
 * set. A job only gets closed after MISS_THRESHOLD consecutive runs where
 * its company's source succeeded but the job didn't reappear — a single
 * missed fetch, or a company whose source failed entirely this run, never
 * closes anything.
 */
const MISS_THRESHOLD = 3

export function reconcileJobs({ freshJobs, previousJobs, succeededCompanyIds, nowIso }) {
  const freshIds = new Set(freshJobs.map((j) => j.id))
  const reconciled = [...freshJobs]

  for (const prevJob of previousJobs) {
    if (freshIds.has(prevJob.id)) continue
    if (!succeededCompanyIds.has(prevJob.sourceGroupId ?? prevJob.companyId)) {
      reconciled.push(prevJob)
      continue
    }
    const missCount = (prevJob.missCount ?? 0) + 1
    if (missCount >= MISS_THRESHOLD) {
      reconciled.push({ ...prevJob, status: 'closed', missCount, lastCheckedAt: nowIso })
    } else {
      reconciled.push({ ...prevJob, missCount, lastCheckedAt: nowIso })
    }
  }

  return reconciled
}

export function shouldKeepPreviousDataset({ connectedCount, attemptedCount, previousOpenCount, freshOpenCount }) {
  const allSourcesFailed = connectedCount === 0 && attemptedCount > 0
  const catastrophicDrop = previousOpenCount >= 20 && freshOpenCount < previousOpenCount * 0.2
  return allSourcesFailed || catastrophicDrop
}

// Shared by the full collector (scripts/collect.mjs) and the fast alert
// watcher (scripts/lib/watch.mjs): how to turn a company directory entry
// into real fetched postings.

import { fetchGreenhouseJobs } from './adapters/greenhouse.mjs'
import { fetchLeverJobs } from './adapters/lever.mjs'
import { fetchAshbyJobs } from './adapters/ashby.mjs'
import { fetchWorkdayJobs } from './adapters/workday.mjs'
import { fetchAmazonJobs } from './adapters/amazon.mjs'
import { fetchAppleJobs } from './adapters/apple.mjs'
import { fetchJpmorganJobs } from './adapters/jpmorgan.mjs'
import { fetchOracleJobs } from './adapters/oracle.mjs'
import { fetchEightfoldJobs } from './adapters/eightfold.mjs'
import { fetchGoldmanJobs } from './adapters/goldman.mjs'
import { fetchGoogleJobs } from './adapters/google.mjs'
import { fetchEightfoldPcsxJobs } from './adapters/eightfoldPcsx.mjs'
import { fetchWalmartJobs } from './adapters/walmart.mjs'
import { fetchIntuitJobs } from './adapters/intuit.mjs'
import { fetchIbmJobs } from './adapters/ibm.mjs'
import { fetchSmartRecruitersJobs } from './adapters/smartrecruiters.mjs'
import { fetchCommunityJobs } from './adapters/community.mjs'
import { fetchAgentJobs } from './adapters/agent.mjs'
import { titleWorthChecking } from './eligibility.mjs'

// "full" is the thorough collection (deep paging); "watch" is the light
// newest-first poll used every minute — one or two pages, and Workday
// detail requests only for postings not seen before.
const ADAPTERS = {
  greenhouse: (source, { mode }) =>
    fetchGreenhouseJobs(source.token, source.discovered || mode === 'watch' ? { titleGate: titleWorthChecking, maxDetails: mode === 'watch' ? 15 : 40 } : {}),
  lever: (source) => fetchLeverJobs(source.token),
  ashby: (source) => fetchAshbyJobs(source.token),
  workday: (source, { mode, skipSourceIds, knownIds }) =>
    mode === 'watch'
      ? fetchWorkdayJobs(source, { queries: source.discovered ? ['', 'software'] : ['', 'software', 'technology', 'graduate'], maxPages: 1, maxDetails: 20, skipSourceIds, titleGate: titleWorthChecking })
      : source.discovered
        ? fetchWorkdayJobs(source, { queries: ['', 'software', 'technology', 'data', 'graduate', 'intern'], maxPages: 1, maxDetails: 40, titleGate: titleWorthChecking, knownPaths: knownIds })
        : fetchWorkdayJobs(source, { queries: ['', 'software engineer', 'developer', 'technology', 'data', 'graduate', 'intern', 'analyst program'], maxPages: 3, titleGate: titleWorthChecking, knownPaths: knownIds }),
  apple: async (_source, { mode }) => {
    const queries = mode === 'watch' ? ['software engineer'] : ['software engineer', 'machine learning', 'data', 'new grad']
    const all = new Map()
    let complete = true
    for (const query of queries) {
      const r = await fetchAppleJobs({ query, maxPages: mode === 'watch' ? 1 : 4 })
      for (const j of r.jobs) all.set(j.sourceJobId, j)
      if (r.coverageComplete === false) complete = false
    }
    return { jobs: [...all.values()], coverageComplete: complete }
  },
  jpmorgan: (_source, { mode }) =>
    mode === 'watch'
      ? fetchJpmorganJobs({ keywords: ['software engineer', 'technology'], maxPages: 1 })
      : fetchJpmorganJobs({ maxPages: 3 }),
  oracle: (source, { mode }) =>
    fetchOracleJobs({
      host: source.host,
      site: source.site,
      // A blank keyword returns everything newest first, which is what catches a brand new posting.
      keywords: mode === 'watch' ? ['', 'software', 'program'] : ['', 'software', 'developer', 'technology', 'program', 'data', 'analyst', 'graduate'],
      maxPages: mode === 'watch' ? 1 : 3,
    }),
  eightfold: (source, { mode }) => fetchEightfoldJobs({ host: source.host, domain: source.domain, maxPages: mode === 'watch' ? 1 : 4 }),
  goldman: (_source, { mode }) =>
    fetchGoldmanJobs({ searchTerms: mode === 'watch' ? ['software engineer'] : ['software engineer', 'engineer'], maxPages: mode === 'watch' ? 1 : 3 }),
  google: (_source, { mode }) =>
    fetchGoogleJobs({ queries: mode === 'watch' ? ['software engineer'] : ['software engineer', 'machine learning', 'data', 'university graduate'], maxPages: mode === 'watch' ? 1 : 3 }),
  walmart: (_source, { mode }) => fetchWalmartJobs({ maxPages: mode === 'watch' ? 1 : 4 }),
  intuit: (_source, { mode }) => fetchIntuitJobs({ maxPages: mode === 'watch' ? 1 : 3 }),
  ibm: (_source, { mode }) => fetchIbmJobs({ maxPages: mode === 'watch' ? 1 : 4 }),
  eightfoldPcsx: (source, { mode }) =>
    fetchEightfoldPcsxJobs({
      host: source.host,
      domain: source.domain,
      queries: mode === 'watch' ? ['software engineer', 'new grad'] : ['software engineer', 'new grad', 'university', 'data scientist', 'machine learning', 'technology analyst'],
      maxPages: mode === 'watch' ? 1 : 4,
    }),
  smartrecruiters: (source, { mode }) => fetchSmartRecruitersJobs({ token: source.token, maxPages: mode === 'watch' ? 1 : 5 }),
  community: () => fetchCommunityJobs(),
  agent: () => fetchAgentJobs(),
  amazon: (_source, { mode }) =>
    fetchAmazonJobs({
      categories: ['software-development', 'systems-quality-security-engineering', 'machine-learning-science', 'data-science', 'solutions-architect'],
      maxPages: mode === 'watch' ? 1 : 4,
    }),
}

// A source's stable identity component for job-id construction: the ATS
// board token, or the Workday tenant.
import { sourceKey } from './sourceKey.mjs'
export { sourceKey }
export { legacySourceKey } from './sourceKey.mjs'

export function slugify(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
}

export async function collectFromCandidate(company, options = {}) {
  const { mode = 'full', skipIdsFor = null, knownIdsFor = null } = options
  const [name, industry, candidates] = company
  const companyId = slugify(name)
  const attempts = []

  for (const candidate of candidates) {
    const fetcher = ADAPTERS[candidate.adapter]
    try {
      const skipSourceIds = skipIdsFor ? skipIdsFor(candidate) : null
      const knownIds = knownIdsFor ? knownIdsFor(candidate) : null
      const { jobs: rawJobs, coverageComplete, ...coverageStats } = await fetcher(candidate, { mode, skipSourceIds, knownIds })
      attempts.push({ ...candidate, ok: true })
      return {
        companyId,
        name,
        industry,
        status: 'connected',
        source: candidate,
        attempts,
        rawJobs,
        coverageComplete,
        coverageStats,
        error: null,
      }
    } catch (err) {
      attempts.push({ ...candidate, ok: false, error: String(err.message ?? err) })
    }
  }

  return {
    companyId,
    name,
    industry,
    status: 'source_failing',
    source: null,
    attempts,
    rawJobs: [],
    error: attempts.map((a) => `${a.adapter}:${sourceKey(a)} -> ${a.error}`).join('; '),
  }
}

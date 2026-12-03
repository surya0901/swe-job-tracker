// Roles found by the Claude scout agent (a scheduled task that searches the web,
// employer career pages, news and forums for early career openings the job lists
// and the ATS crawl miss). The agent commits them to scripts/data/agent-finds.json.
import { readFileSync } from 'node:fs'

const MAX_AGE_DAYS = 45
export const AGENT_FILE = new URL('../../data/agent-finds.json', import.meta.url)

export function readAgentFinds(file = AGENT_FILE) {
  try {
    const d = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(d) ? d : d.jobs ?? []
  } catch {
    return []
  }
}

export function agentJobsFrom(finds, now = Date.now()) {
  return finds
    .filter((f) => f && f.company && f.title && /^https?:\/\//.test(f.url ?? ''))
    .filter((f) => !f.found || now - Date.parse(f.found) < MAX_AGE_DAYS * 86400000)
    .map((f) => {
      const intern = f.jobType === 'internship'
      const posted = f.posted && !Number.isNaN(Date.parse(f.posted)) ? new Date(f.posted).toISOString() : null
      return {
        sourceJobId: `agent-${f.url}`,
        companyName: String(f.company),
        title: String(f.title),
        location: String(f.location ?? ''),
        applyUrl: f.url,
        sourceUrl: f.source ?? f.url,
        description: String(f.note ?? ''),
        postedAt: posted,
        postedAtProvenance: posted ? 'agent_reported' : 'unavailable',
        sourceUpdatedAt: null,
        department: '',
        newGradListed: !intern,
        internListed: intern,
        listedOn: 'the Claude scout agent (employer site)',
      }
    })
}

export async function fetchAgentJobs() {
  return { jobs: agentJobsFrom(readAgentFinds()), coverageComplete: true }
}

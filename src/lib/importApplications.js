// Bulk import of applications you already sent (for example a list built
// from your inbox) into your local tracker data. Imported entries become
// unverified custom jobs, exactly like ones added by hand, so nothing here
// touches the catalog. Your own edits always win: an entry you changed
// after importing is never overwritten by a later import.

import { STATUSES } from './constants'

export const IMPORT_FORMAT = 'swe-tracker-import'
export const IMPORT_VERSION = 1
const MAX_ENTRIES = 2000
const MAX_TEXT = 500

function clean(value, max = MAX_TEXT) {
  if (typeof value !== 'string') return ''
  // oxlint-disable-next-line no-control-regex -- stripping control characters is the point
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
}

function cleanDate(value) {
  const s = clean(value, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : ''
}

function norm(s) {
  return (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

export function importKey({ companyName, title, reqId }) {
  return [norm(companyName), norm(reqId) || norm(title)].join('|')
}

// Returns { entries, errors }. Throws only when the file as a whole is not
// an import file, so one bad row never blocks the rest.
export function parseImportFile(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('That file is not valid JSON.')
  }
  if (!data || data.format !== IMPORT_FORMAT || data.version !== IMPORT_VERSION || !Array.isArray(data.applications)) {
    throw new Error('That file is not a tracker import file.')
  }
  if (data.applications.length > MAX_ENTRIES) {
    throw new Error(`An import file can hold at most ${MAX_ENTRIES} applications.`)
  }

  const entries = []
  const errors = []
  data.applications.forEach((raw, i) => {
    const companyName = clean(raw?.companyName, 120)
    const status = clean(raw?.status, 20)
    if (!companyName) {
      errors.push(`Row ${i + 1}: missing company name`)
      return
    }
    if (!STATUSES.includes(status)) {
      errors.push(`Row ${i + 1}: unknown status "${status}"`)
      return
    }
    entries.push({
      companyName,
      title: clean(raw?.title, 200) || 'Application',
      reqId: clean(raw?.reqId, 60),
      status,
      notes: clean(raw?.notes, 1000),
      appliedAt: cleanDate(raw?.appliedAt),
      location: clean(raw?.location, 120),
    })
  })
  return { entries, errors }
}

// Pure merge: returns the next state plus counts. `now` is injectable for tests.
export function mergeImport(state, entries, now = new Date().toISOString()) {
  const customJobs = [...(state.customJobs ?? [])]
  const byKey = new Map()
  customJobs.forEach((job, index) => {
    const key = job.importKey ?? importKey({ companyName: job.companyName, title: job.title, reqId: job.reqId })
    if (!byKey.has(key)) byKey.set(key, index)
  })

  let added = 0
  let updated = 0
  let kept = 0
  const fresh = []

  for (const entry of entries) {
    const key = importKey(entry)
    const index = byKey.get(key)

    if (index === undefined) {
      const job = {
        id: `custom-import-${key.replace(/[^a-z0-9]+/g, '-').slice(0, 80)}-${fresh.length}`,
        companyName: entry.companyName,
        title: entry.title,
        reqId: entry.reqId,
        industry: 'Unspecified',
        programType: 'Standard',
        location: entry.location || 'Not specified',
        country: 'Unspecified',
        workArrangement: 'Unspecified',
        applyUrl: '',
        sourceUrl: '',
        description: '',
        status: entry.status,
        notes: entry.notes,
        verified: false,
        source: 'import',
        importKey: key,
        imported: { status: entry.status, notes: entry.notes },
        appliedAt: entry.appliedAt || null,
        // Use the application date so a big import doesn't flood "new" views.
        firstSeenAt: entry.appliedAt ? `${entry.appliedAt}T12:00:00.000Z` : now,
        importedAt: now,
      }
      byKey.set(key, customJobs.length + fresh.length)
      fresh.push(job)
      added++
      continue
    }

    if (index >= customJobs.length) {
      // duplicate row inside the same file: first one wins
      kept++
      continue
    }

    const existing = customJobs[index]
    const untouchedSinceImport =
      existing.source === 'import' &&
      existing.imported &&
      existing.status === existing.imported.status &&
      (existing.notes ?? '') === (existing.imported.notes ?? '')

    if (!untouchedSinceImport) {
      kept++
      continue
    }
    if (existing.status === entry.status && existing.notes === entry.notes) {
      kept++
      continue
    }
    customJobs[index] = {
      ...existing,
      status: entry.status,
      notes: entry.notes,
      imported: { status: entry.status, notes: entry.notes },
      appliedAt: existing.appliedAt || entry.appliedAt || null,
      importedAt: now,
    }
    updated++
  }

  return {
    state: { ...state, customJobs: [...fresh, ...customJobs] },
    added,
    updated,
    kept,
  }
}

import { describe, it, expect } from 'vitest'
import { parseImportFile, mergeImport, importKey } from '../src/lib/importApplications'

const file = (applications) => JSON.stringify({ format: 'swe-tracker-import', version: 1, applications })
const NOW = '2026-12-03T12:00:00.000Z'

describe('parseImportFile', () => {
  it('rejects files that are not import files', () => {
    expect(() => parseImportFile('not json')).toThrow(/valid JSON/)
    expect(() => parseImportFile(JSON.stringify({ applications: [] }))).toThrow(/import file/)
  })

  it('keeps good rows and reports bad ones', () => {
    const { entries, errors } = parseImportFile(
      file([
        { companyName: 'Acme', title: 'SWE I', reqId: '123', status: 'Applied', appliedAt: '2026-11-20' },
        { companyName: '', status: 'Applied' },
        { companyName: 'Beta', status: 'Ghosted' },
      ]),
    )
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ companyName: 'Acme', reqId: '123', status: 'Applied', appliedAt: '2026-11-20' })
    expect(errors).toHaveLength(2)
  })

  it('drops malformed dates and control characters', () => {
    const { entries } = parseImportFile(file([{ companyName: 'Acme\u0007', status: 'OA', appliedAt: '11/20/2026' }]))
    expect(entries[0].companyName).toBe('Acme')
    expect(entries[0].appliedAt).toBe('')
  })
})

describe('mergeImport', () => {
  const entry = { companyName: 'Acme', title: 'SWE I', reqId: '123', status: 'Applied', notes: 'n', appliedAt: '2026-11-20', location: '' }

  it('adds new applications as unverified custom jobs dated by application day', () => {
    const { state, added } = mergeImport({ overrides: {}, customJobs: [] }, [entry], NOW)
    expect(added).toBe(1)
    const job = state.customJobs[0]
    expect(job.id.startsWith('custom-')).toBe(true)
    expect(job).toMatchObject({ status: 'Applied', verified: false, source: 'import', firstSeenAt: '2026-11-20T12:00:00.000Z' })
  })

  it('updates an imported job on re-import only while you have not edited it', () => {
    const first = mergeImport({ overrides: {}, customJobs: [] }, [entry], NOW).state
    const again = mergeImport(first, [{ ...entry, status: 'Interview' }], NOW)
    expect(again.updated).toBe(1)
    expect(again.state.customJobs[0].status).toBe('Interview')

    const edited = { ...again.state, customJobs: [{ ...again.state.customJobs[0], status: 'Offer' }] }
    const third = mergeImport(edited, [{ ...entry, status: 'Rejected' }], NOW)
    expect(third.kept).toBe(1)
    expect(third.state.customJobs[0].status).toBe('Offer')
  })

  it('never changes a job you added by hand', () => {
    const manual = { id: 'custom-1', companyName: 'Acme', title: 'SWE I', status: 'OA', notes: 'mine' }
    const { state, kept, added } = mergeImport({ overrides: {}, customJobs: [manual] }, [{ ...entry, reqId: '' }], NOW)
    expect(added).toBe(0)
    expect(kept).toBe(1)
    expect(state.customJobs[0]).toEqual(manual)
  })

  it('keeps the first of two identical rows in one file and leaves overrides alone', () => {
    const overrides = { 'cat-1': { status: 'Applied' } }
    const { state, added, kept } = mergeImport({ overrides, customJobs: [] }, [entry, { ...entry, status: 'Rejected' }], NOW)
    expect(added).toBe(1)
    expect(kept).toBe(1)
    expect(state.overrides).toBe(overrides)
    expect(state.customJobs[0].status).toBe('Applied')
  })

  it('matches on requisition id when present, title otherwise', () => {
    expect(importKey({ companyName: 'J.P. Morgan', title: 'X', reqId: 'R-1' })).toBe('j p morgan|r 1')
    expect(importKey({ companyName: 'Acme', title: 'SWE, I', reqId: '' })).toBe('acme|swe i')
  })
})

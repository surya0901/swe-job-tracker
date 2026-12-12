// Fetch posting text for Pyforge roles that still have none, with a much bigger budget than the hourly
// collect run gets. Roles in the daily apply feed go first. Text goes to public/data/postings-extra.json.gz,
// a file the hourly run never writes (so the two never overwrite each other); collect.mjs folds it in.
// Usage: node scripts/backfillPostings.mjs [minutes=50] [limit=6000]
import { readFile, writeFile } from 'node:fs/promises'
import { gunzipSync, gzipSync } from 'node:zlib'
import path from 'node:path'
import { enrichPostings } from './lib/enrich.mjs'

const DATA = path.join(process.cwd(), 'public', 'data')
const minutes = Number(process.argv[2] ?? 50)
const limit = Number(process.argv[3] ?? 6000)
const gz = async (f) => { try { return JSON.parse(gunzipSync(await readFile(path.join(DATA, f))).toString('utf8')) } catch { return {} } }

const jobs = JSON.parse(await readFile(path.join(DATA, 'jobs.json'), 'utf8'))
const feed = new Set(JSON.parse(await readFile(path.join(DATA, 'apply-feed.json'), 'utf8')).jobs.map((j) => j.id))
const saved = await gz('postings.json.gz')
const extra = await gz('postings-extra.json.gz')
const have = (id) => (saved[id]?.length ?? 0) >= 200 || (extra[id]?.length ?? 0) >= 200
// Feed roles first, then every other open early career role.
const todo = [...jobs.filter((j) => feed.has(j.id) && !have(j.id)), ...jobs.filter((j) => !feed.has(j.id) && !have(j.id))]
const found = {}
const r = await enrichPostings(todo, found, { limit, concurrency: 16, misses: {}, deadlineMs: minutes * 60 * 1000 })
Object.assign(extra, found)
// Keep only open roles so the file doesn't grow forever.
const open = new Set(jobs.filter((j) => j.status === 'open').map((j) => j.id))
for (const id of Object.keys(extra)) if (!open.has(id)) delete extra[id]
await writeFile(path.join(DATA, 'postings-extra.json.gz'), gzipSync(JSON.stringify(extra)))
const inFeed = Object.keys(found).filter((id) => feed.has(id)).length
console.log('Backfill:', JSON.stringify({ ...r, feedRolesGot: inFeed, extraTotal: Object.keys(extra).length }))

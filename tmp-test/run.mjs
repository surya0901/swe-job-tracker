import { readFileSync } from 'node:fs'
import { enrichPostings } from '../scripts/lib/enrich.mjs'
const urls = JSON.parse(readFileSync(new URL('./urls.json', import.meta.url)))
const jobs = urls.map((u, i) => ({ id: `t${i}`, status: 'open', applyUrl: u }))
const saved = {}
const r = await enrichPostings(jobs, saved, { limit: 100, concurrency: 5 })
console.log(JSON.stringify(r, null, 1))
for (const j of jobs) console.log(saved[j.id] ? `OK ${saved[j.id].length}` : 'MISS', j.applyUrl, '|', (saved[j.id] ?? '').slice(0, 160).replace(/\s+/g, ' '))

#!/usr/bin/env node
// Fast alert watcher CLI. Used by .github/workflows/watch.yml (every ~5
// minutes) and runnable locally:  node scripts/watch.mjs [--dry]
// State lives in WATCH_STATE_PATH (default .watch/state.json); on a first
// run it is seeded from the committed dataset so existing postings don't
// trigger a flood of "new" alerts.

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { atsCandidateCompanies, workdayCandidateCompanies, discoveredCandidateCompanies, communityCompany } from './companies.mjs'
import { runWatch, emptyState } from './lib/watch.mjs'
import { isTopCompany } from './bigCompanies.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STATE_PATH = process.env.WATCH_STATE_PATH || path.join(ROOT, '.watch', 'state.json')
const dry = process.argv.includes('--dry')

if (process.argv.includes('--test')) {
  const { deliver, configuredChannels } = await import('./lib/notify.mjs')
  const channels = configuredChannels(process.env)
  if (channels.length === 0) {
    console.log('No channel configured: set NTFY_TOPIC and/or RESEND_API_KEY + ALERT_EMAIL_TO.')
    process.exit(1)
  }
  const result = await deliver(
    {
      subject: 'Test alert: job alerts are working',
      text: 'This is a test from your job tracker watcher. Real alerts look like this, with an Apply link.',
      html: '<p>This is a test from your job tracker watcher. Real alerts look like this, with an Apply link.</p>',
      firstUrl: process.env.SITE_URL || 'https://surya0901.github.io/swe-job-tracker/',
    },
    process.env,
  )
  console.log(`Test alert: delivered=[${result.delivered}] failed=${JSON.stringify(result.failed)}`)
  process.exit(result.delivered.length ? 0 : 1)
}

async function readJson(p, fallback) {
  try {
    return JSON.parse(await readFile(p, 'utf-8'))
  } catch {
    return fallback
  }
}

async function seedFromDataset() {
  const state = emptyState()
  const nowIso = new Date().toISOString()
  for (const job of await readJson(path.join(ROOT, 'public/data/jobs.json'), [])) state.seen[job.id] = nowIso
  for (const c of await readJson(path.join(ROOT, 'public/data/companies.json'), [])) {
    if (c.status === 'connected') state.companies[c.companyId] = true
  }
  return state
}

// Every source, not only the top tier. "Hot" sources are polled on every pass:
// hand-picked companies, big companies, employers with NJ roles, and boards
// that posted a new grad or intern role in the last 30 days. The rest are
// split in three and take turns, so a pass stays short.
const isHot = ([name, , cands]) => {
  const c = cands[0] ?? {}
  if (!c.discovered) return true
  return isTopCompany(name) || c.nj || Date.now() / 1000 - (c.latestPostingSec ?? 0) < 30 * 86400
}
const allSources = [...atsCandidateCompanies, ...workdayCandidateCompanies, ...discoveredCandidateCompanies, communityCompany]
const hot = allSources.filter(isHot)
const cold = allSources.filter((c) => !isHot(c))
let passNo = 0
let candidates = hot
const nextCandidates = () => [...hot, ...cold.filter((_, i) => i % 3 === passNo++ % 3)]
console.log(`Sources: ${allSources.length} (${hot.length} every pass, ${cold.length} in rotation)`)
let state = (await readJson(STATE_PATH, null)) ?? (await seedFromDataset())

// --loop: keep polling for WATCH_LOOP_MINUTES (default 330, under GitHub's
// 6 hour job limit). GitHub's cron runs this workflow only a few times a day
// in practice, so one long run that polls every few minutes is what makes
// alerts actually fast. The workflow starts its own next run when this ends.
const loop = process.argv.includes('--loop')
const loopUntil = Date.now() + Number(process.env.WATCH_LOOP_MINUTES || 330) * 60000
const MIN_GAP_MS = Number(process.env.WATCH_MIN_GAP_MINUTES || 3) * 60000
const REFRESH_SITE_EVERY_MS = 2 * 3600000
let lastSiteRefresh = Date.now()

async function onePass() {
  const started = Date.now()
  candidates = nextCandidates()
  const { state: next, alerts, summary } = await runWatch({
    candidates,
    state,
    env: dry ? {} : process.env,
    siteUrl: process.env.SITE_URL || 'https://surya0901.github.io/swe-job-tracker/',
  })
  console.log(
    `[${new Date().toISOString()}] Polled ${summary.polled} sources (${summary.connected} ok, ${summary.failing.length} failing) in ${Math.round((Date.now() - started) / 1000)}s. ` +
      `New qualifying roles: ${summary.newWorthy}. First-poll baselined: ${summary.baselined}.`,
  )
  for (const f of summary.failing.slice(0, 15)) console.log(`  source failing: ${f.name} — ${String(f.error).slice(0, 120)}`)
  for (const j of alerts) console.log(`  NEW: ${j.companyName} — ${j.title} (${j.location}) ${j.applyUrl}`)
  if (alerts.length) {
    console.log(`  delivery: ok=[${summary.delivery.delivered}] failed=${JSON.stringify(summary.delivery.failed)} configured=[${summary.delivery.configured}]`)
    if (summary.delivery.configured.length === 0) console.log('  (no email/push channel configured — alerts printed only)')
  }
  state = next
  if (!dry) {
    await mkdir(path.dirname(STATE_PATH), { recursive: true })
    await writeFile(STATE_PATH, JSON.stringify(state))
  }
  if (summary.delivery.failed.length && !summary.delivery.delivered.length) process.exitCode = 1
  return Date.now() - started
}

async function dispatch(workflow) {
  if (!process.env.GH_TOKEN || !process.env.GITHUB_REPOSITORY) return
  const { execFile } = await import('node:child_process')
  await new Promise((resolve) => execFile('gh', ['workflow', 'run', workflow, '-R', process.env.GITHUB_REPOSITORY], (err, out, errOut) => {
    console.log(err ? `  could not start ${workflow}: ${errOut || err.message}` : `  started ${workflow}`)
    resolve()
  }))
}

do {
  const took = await onePass()
  if (!loop) break
  if (Date.now() - lastSiteRefresh > REFRESH_SITE_EVERY_MS) {
    await dispatch('deploy.yml') // refresh the website's full dataset too
    lastSiteRefresh = Date.now()
  }
  const wait = Math.max(0, MIN_GAP_MS - took)
  if (Date.now() + wait + 5 * 60000 > loopUntil) break
  await new Promise((r) => setTimeout(r, wait))
} while (true)

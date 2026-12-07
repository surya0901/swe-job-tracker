const DEFAULT_TIMEOUT_MS = 12000
const DEFAULT_RETRIES = 3

// Workday rate-limits by client IP, per Workday cluster: in one run, boards on
// wd1/wd3/wd5 got HTTP 429 while wd12/wd108/wd501 boards from the same runner
// were fine. So each cluster (wd1, wd5, ...) gets its own small request pool
// rather than one pool for all of Workday.
const HOST_LIMITS = [
  { test: /myworkdayjobs\.com/, key: (url) => `workday:${(url.match(/\.(wd\d+)\.myworkdayjobs\.com/) ?? [])[1] ?? 'other'}`, limit: 2, gapMs: 250 },
  { test: /oraclecloud\.com/, key: () => 'oracle', limit: 6, gapMs: 0 },
]
const pools = new Map()
function poolFor(url) {
  const rule = HOST_LIMITS.find((r) => r.test.test(url))
  if (!rule) return null
  const key = rule.key(url)
  if (!pools.has(key)) pools.set(key, { rule, active: 0, queue: [], pausedUntil: 0 })
  return pools.get(key)
}
async function withHostSlot(pool, fn) {
  if (!pool) return fn()
  if (pool.active >= pool.rule.limit) await new Promise((resolve) => pool.queue.push(resolve))
  pool.active++
  try {
    // After a 429 the whole pool waits out the cooldown before its next request.
    while (Date.now() < pool.pausedUntil) await new Promise((r) => setTimeout(r, pool.pausedUntil - Date.now()))
    return await fn()
  } finally {
    // A short gap before the next request in this pool keeps us under the host's rate limit.
    if (pool.rule.gapMs) await new Promise((r) => setTimeout(r, pool.rule.gapMs))
    pool.active--
    pool.queue.shift()?.()
  }
}

export async function fetchWithRetry(url, options = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, retries = DEFAULT_RETRIES, ...fetchOptions } = options
  const pool = poolFor(String(url))

  let lastError
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await withHostSlot(pool, () => fetchOnce(url, timeoutMs, fetchOptions))
    } catch (err) {
      lastError = err
      if (attempt < retries) {
        // A 429 means the host is throttling us, so wait much longer than for
        // a transient network error before the next attempt. The wait happens
        // outside the pool slot, and a 429 pauses the whole pool, so one
        // throttled board no longer holds a slot for a minute while others
        // keep hitting the same limit.
        const base = err.rateLimited ? 8000 : 400
        const backoffMs = base * 2 ** attempt + Math.random() * 200
        if (err.rateLimited && pool) pool.pausedUntil = Math.max(pool.pausedUntil, Date.now() + Math.min(backoffMs, 15000))
        await new Promise((r) => setTimeout(r, backoffMs))
      }
    }
  }
  throw lastError
}

async function fetchOnce(url, timeoutMs, fetchOptions) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { ...fetchOptions, signal: controller.signal })
    if (res.status === 429 || res.status >= 500) {
      throw Object.assign(new Error(`HTTP ${res.status}`), { rateLimited: res.status === 429 })
    }
    return res
  } finally {
    clearTimeout(timer)
  }
}

// Simple bounded-concurrency runner — avoids hammering sources and avoids
// needing an extra dependency for a scheduled CI job.
export async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length)
  let nextIndex = 0

  async function runNext() {
    const i = nextIndex++
    if (i >= items.length) return
    results[i] = await worker(items[i], i)
    await runNext()
  }

  const runners = Array.from({ length: Math.min(limit, items.length) }, runNext)
  await Promise.all(runners)
  return results
}

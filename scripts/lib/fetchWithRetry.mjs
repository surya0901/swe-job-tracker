const DEFAULT_TIMEOUT_MS = 12000
const DEFAULT_RETRIES = 3

// Workday appears to rate-limit by client IP across every company it hosts
// (NVIDIA, Adobe, Cisco, BofA all returned 429 in the same poll), so all
// Workday requests share one small pool no matter which company they are for.
const HOST_LIMITS = [{ test: /myworkdayjobs\.com/, limit: 2, gapMs: 250 }, { test: /oraclecloud\.com/, limit: 6, gapMs: 0 }]
const pools = new Map()
async function withHostSlot(url, fn) {
  const rule = HOST_LIMITS.find((r) => r.test.test(url))
  if (!rule) return fn()
  const pool = pools.get(rule) ?? { active: 0, queue: [] }
  pools.set(rule, pool)
  if (pool.active >= rule.limit) await new Promise((resolve) => pool.queue.push(resolve))
  pool.active++
  try {
    return await fn()
  } finally {
    // A short gap before the next request in this pool keeps us under the host's rate limit.
    if (rule.gapMs) await new Promise((r) => setTimeout(r, rule.gapMs))
    pool.active--
    pool.queue.shift()?.()
  }
}

export async function fetchWithRetry(url, options = {}) {
  return withHostSlot(String(url), () => fetchWithRetryInner(url, options))
}

async function fetchWithRetryInner(url, options = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, retries = DEFAULT_RETRIES, ...fetchOptions } = options

  let lastError
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(url, { ...fetchOptions, signal: controller.signal })
      clearTimeout(timer)
      if (res.status === 429 || res.status >= 500) {
        throw Object.assign(new Error(`HTTP ${res.status}`), { rateLimited: res.status === 429 })
      }
      return res
    } catch (err) {
      clearTimeout(timer)
      lastError = err
      if (attempt < retries) {
        // A 429 means the host is throttling us, so wait much longer than for
        // a transient network error before the next attempt.
        const base = err.rateLimited ? 8000 : 400
        const backoffMs = base * 2 ** attempt + Math.random() * 200
        await new Promise((r) => setTimeout(r, backoffMs))
      }
    }
  }
  throw lastError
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

// Safe local logo proxy + disk cache for built-in and Agent-discovered companies.
// Strictly validates domains, limits payload size, verifies image MIME types, and caches on disk.

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeDomain } from './company-domains.mjs'

const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000
const NEGATIVE_TTL_MS = 10 * 60 * 1000
const MAX_NEGATIVE_CACHE = 512
const MAX_LOGO_BYTES = 256 * 1024
const FETCH_TIMEOUT_MS = 3000

const ALLOWED_TYPES = new Map([
  ['image/png', 'png'],
  ['image/x-icon', 'ico'],
  ['image/vnd.microsoft.icon', 'ico'],
  ['image/webp', 'webp'],
  ['image/jpeg', 'jpg'],
])

const EXT_TO_MIME = {
  png: 'image/png',
  ico: 'image/x-icon',
  webp: 'image/webp',
  jpg: 'image/jpeg',
}

const inFlight = new Map()
const negativeCache = new Map()

function setNegativeCache(cacheKey, now = Date.now()) {
  if (negativeCache.has(cacheKey)) negativeCache.delete(cacheKey)
  if (negativeCache.size >= MAX_NEGATIVE_CACHE) {
    for (const [key, ts] of negativeCache) {
      if (now - ts >= NEGATIVE_TTL_MS) negativeCache.delete(key)
    }
    while (negativeCache.size >= MAX_NEGATIVE_CACHE) {
      const oldest = negativeCache.keys().next().value
      if (oldest === undefined) break
      negativeCache.delete(oldest)
    }
  }
  negativeCache.set(cacheKey, now)
}

function isValidIco(buf) {
  if (!buf || buf.length < 22) return false
  if (buf[0] !== 0x00 || buf[1] !== 0x00 || (buf[2] !== 0x01 && buf[2] !== 0x02) || buf[3] !== 0x00) return false
  const count = buf.readUInt16LE(4)
  const headerEnd = 6 + count * 16
  if (count < 1 || count > 64 || headerEnd > buf.length) return false
  for (let i = 0; i < count; i += 1) {
    const offset = buf.readUInt32LE(6 + i * 16 + 12)
    if (offset >= headerEnd && offset + 8 <= buf.length) return true
  }
  return false
}

function sniffImageMime(buf) {
  if (!buf || buf.length < 4) return ''
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (isValidIco(buf)) return 'image/x-icon'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return ''
}

async function readCachedLogo(cacheDir, domain) {
  let freshHit = null
  let freshMtime = -Infinity
  let stale = null
  let staleMtime = -Infinity
  for (const [ext] of Object.entries(EXT_TO_MIME)) {
    const file = join(cacheDir, `${domain}.${ext}`)
    try {
      const info = await stat(file)
      const buffer = await readFile(file)
      if (buffer.length === 0 || buffer.length > MAX_LOGO_BYTES) continue
      const contentType = sniffImageMime(buffer)
      if (!contentType) continue
      const isFresh = Date.now() - info.mtimeMs <= CACHE_TTL_MS
      if (isFresh) {
        if (info.mtimeMs > freshMtime) {
          freshHit = { buffer, contentType, fresh: true }
          freshMtime = info.mtimeMs
        }
      } else if (info.mtimeMs > staleMtime) {
        stale = { buffer, contentType }
        staleMtime = info.mtimeMs
      }
    } catch {}
  }
  if (freshHit) return freshHit
  return stale ? { ...stale, fresh: false } : null
}

const PRIVATE_HOST_SUFFIXES = ['.local', '.internal', '.localhost', '.lan', '.home', '.arpa', '.localdomain']

function isSafeLogoTarget(rawUrl) {
  let parsed
  try { parsed = new URL(rawUrl) } catch { return null }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (parsed.port && parsed.port !== '443') return null
  const host = parsed.hostname.toLowerCase()
  if (!host || host === 'localhost' || PRIVATE_HOST_SUFFIXES.some(sfx => host.endsWith(sfx))) return null
  if (!normalizeDomain(host)) return null
  return parsed.href
}

async function readBoundedBody(res, controller) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const arr = new Uint8Array(await res.arrayBuffer())
    return arr.length >= 32 && arr.length <= MAX_LOGO_BYTES ? Buffer.from(arr) : null
  }
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > MAX_LOGO_BYTES) {
        await reader.cancel().catch(() => {})
        controller.abort()
        return null
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } finally {
    reader.releaseLock?.()
  }
  if (total < 32) return null
  return Buffer.concat(chunks, total)
}

async function tryFetchUrl(url, fetchImpl) {
  const safeStart = isSafeLogoTarget(url)
  if (!safeStart) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    let currentUrl = safeStart
    let res = null
    for (let hop = 0; hop < 2; hop += 1) {
      res = await fetchImpl(currentUrl, {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          accept: 'image/png,image/webp,image/x-icon,image/*;q=0.8,*/*;q=0.1',
        },
      })
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        if (!location || hop >= 1) return null
        let resolved
        try { resolved = new URL(location, currentUrl).href } catch { return null }
        const safeNext = isSafeLogoTarget(resolved)
        if (!safeNext) return null
        currentUrl = safeNext
        continue
      }
      break
    }
    if (!res || !res.ok) return null
    const len = Number(res.headers.get('content-length') || 0)
    if (len > MAX_LOGO_BYTES) return null
    const buf = await readBoundedBody(res, controller)
    if (!buf) return null
    const mime = sniffImageMime(buf)
    if (!mime) return null
    return { buffer: buf, contentType: mime }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchCompanyLogo(rawDomain, cacheDir, { fetchImpl = globalThis.fetch } = {}) {
  const domain = normalizeDomain(rawDomain)
  if (!domain || !cacheDir) return null

  const cached = await readCachedLogo(cacheDir, domain)
  if (cached?.fresh) return { buffer: cached.buffer, contentType: cached.contentType }
  const stale = cached ? { buffer: cached.buffer, contentType: cached.contentType } : null

  const cacheKey = `${join(cacheDir, '.')}\0${domain}`

  const startRefresh = () => {
    if (inFlight.has(cacheKey)) return inFlight.get(cacheKey)
    const negAt = negativeCache.get(cacheKey)
    if (negAt && Date.now() - negAt < NEGATIVE_TTL_MS) return Promise.resolve(stale)

    const job = (async () => {
      try {
        const candidates = [
          ...(domain === 'bytedance.com' || domain === 'jobs.bytedance.com'
            ? ['https://joinbytedance.com/icon.ico']
            : []),
          `https://${domain}/apple-touch-icon.png`,
          `https://${domain}/favicon.ico`,
          ...(!domain.startsWith('www.') ? [
            `https://www.${domain}/apple-touch-icon.png`,
            `https://www.${domain}/favicon.ico`,
          ] : []),
        ]
        const settled = await Promise.all(candidates.map(url => tryFetchUrl(url, fetchImpl)))
        const hit = settled.find(Boolean) || null
        if (hit) {
          negativeCache.delete(cacheKey)
          const ext = ALLOWED_TYPES.get(hit.contentType) || 'png'
          try {
            await mkdir(cacheDir, { recursive: true, mode: 0o700 })
            await writeFile(join(cacheDir, `${domain}.${ext}`), hit.buffer, { mode: 0o600 })
          } catch {}
          return hit
        }
        setNegativeCache(cacheKey, Date.now())
        return stale
      } finally {
        inFlight.delete(cacheKey)
      }
    })()

    inFlight.set(cacheKey, job)
    return job
  }

  if (stale) {
    void startRefresh().catch(() => {})
    return stale
  }
  return startRefresh()
}

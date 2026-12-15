import { resolveActiveTimeZone, zonedParts } from './timezone.mjs'

export const PUBLICATION_FILTERS = ['all', 'week', 'month', 'older']

// Preserve date-only values: a source that gives a day has not given an instant.
export function normalizePublishedAt(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const ms = Date.parse(value)
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? value : ''
  }
  if (typeof value === 'string' && /^\d{13}$/.test(value)) value = Number(value)
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value))) return ''
  const ms = typeof value === 'number' ? value : Date.parse(value)
  if (!Number.isFinite(ms) || ms < Date.UTC(2000, 0, 1) || ms >= Date.UTC(2100, 0, 1)) return ''
  if (typeof value === 'string' && !normalizePublishedAt(value.slice(0, 10))) return ''
  return new Date(ms).toISOString()
}

// Only fields verified to mean publication are mapped. Never use update/first-seen time.
export function postingPublication(provider, posting) {
  const raw = provider === 'feishu' ? posting?.publish_time
    : provider === 'alibaba' ? posting?.publishTime
      : provider === 'baidu' ? posting?.publishDate : undefined
  const publishedAt = normalizePublishedAt(raw)
  return publishedAt ? { publishedAt } : {}
}

export function publicationDateText(value, { timeZone, full = false } = {}) {
  const normalized = normalizePublishedAt(value)
  if (!normalized || normalized.length === 10) return normalized
  const zone = resolveActiveTimeZone(timeZone)
  const parts = zonedParts(new Date(normalized), zone)
  const day = `${parts.yearStr}-${parts.monthStr}-${parts.dayStr}`
  return full ? `${day} ${parts.hourStr}:${parts.minuteStr} (${zone})` : day
}

// Calendar days in the display timezone, inclusive of today. DST does not change the window.
export function matchesPublicationFilter(job, filter = 'all', { now = Date.now(), timeZone } = {}) {
  if (!PUBLICATION_FILTERS.includes(filter) || filter === 'all') return true
  const day = publicationDateText(job?.publishedAt, { timeZone })
  if (!day) return false
  const today = publicationDateText(new Date(now).toISOString(), { timeZone })
  const age = Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000)
  if (age < 0) return false
  return filter === 'week' ? age < 7 : filter === 'month' ? age < 30 : age >= 30
}

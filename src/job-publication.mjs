import { normalizeLocale, translate } from './i18n/index.mjs'
import { resolveActiveTimeZone } from './timezone.mjs'

// Preserve date-only values: a source that gives a day has not given an instant.
export function normalizePublishedAt(value) {
  if (typeof value === 'number') value = String(value)
  if (typeof value !== 'string') return ''
  if (/^20\d{2}-\d{2}-\d{2}$/.test(value)) {
    const ms = Date.parse(value)
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? value : ''
  }
  const epoch = /^\d{13}$/.test(value)
  if (!epoch && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return ''
  if (!epoch && !normalizePublishedAt(value.slice(0, 10))) return ''
  const ms = epoch ? Number(value) : Date.parse(value)
  if (!Number.isFinite(ms) || ms < Date.UTC(2000, 0, 1) || ms >= Date.UTC(2100, 0, 1)) return ''
  return new Date(ms).toISOString()
}

// Only fields verified to mean publication are mapped. Never use update/first-seen time.
const publicationFields = new Map([
  ['feishu', 'publish_time'],
  ['alibaba', 'publishTime'],
  ['baidu', 'publishDate'],
  ['ashby', 'publishedAt'],
  ['greenhouse', 'first_published'],
  ['xiaohongshu', 'publishTime'],
  ['trip', 'publishDate'],
  ['jd', 'formatPublishTime'],
])

export function postingPublication(provider, posting, slug = '') {
  if (provider === 'amazon') {
    const raw = posting?.posted_date
    const date = typeof raw === 'string' && /^[A-Z][a-z]+ \d{1,2}, 20\d{2}$/.test(raw)
      ? new Date(raw + ' UTC') : null
    const publishedAt = normalizePublishedAt(date?.toJSON()?.slice(0, 10))
    const formatted = publishedAt && date.toLocaleDateString('en-US', {
      month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
    })
    return publishedAt && formatted === raw ? { publishedAt } : {}
  }
  const field = publicationFields.get(provider)
  if (!field || (provider === 'jd' && slug === 'campus')) return {}
  const publishedAt = normalizePublishedAt(posting?.[field])
  return publishedAt ? { publishedAt } : {}
}

function publicationFormatter(timeZone, full = false) {
  let formatter
  let zone = String(timeZone || '').trim() || undefined
  return value => {
    const normalized = normalizePublishedAt(value)
    if (!normalized || normalized.length === 10) return normalized
    if (!formatter) {
      const options = {
        year: 'numeric', month: '2-digit', day: '2-digit',
        ...(full ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}),
      }
      // Let the formatter validate the zone itself, avoiding a separate Intl instance.
      try {
        formatter = new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone })
      } catch (error) {
        if (!(error instanceof RangeError)) throw error
        zone = resolveActiveTimeZone()
        formatter = new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone })
      }
      zone ??= formatter.resolvedOptions().timeZone
    }
    const parts = Object.fromEntries(formatter.formatToParts(new Date(normalized)).map(part => [part.type, part.value]))
    const day = `${parts.year}-${parts.month}-${parts.day}`
    return full ? `${day} ${parts.hour}:${parts.minute} (${zone})` : day
  }
}

export function publicationDateText(value, { timeZone, full = false } = {}) {
  return publicationFormatter(timeZone, full)(value)
}

// Compare calendar dates at UTC midnight, even on 23- or 25-hour days.
// Date-only sources in ahead-of-local zones can read one day ahead; treat them as today.
function calendarAge(today, day) {
  const diff = (Date.parse(today) - Date.parse(day)) / 86_400_000
  return diff === -1 ? 0 : diff
}

function inFirstWeek(ageDays) {
  return ageDays >= 0 && ageDays < 7
}

function publicationAge(value, now, timeZone) {
  const dayOf = publicationFormatter(timeZone)
  const exactDay = dayOf(value)
  if (!exactDay) return null
  const today = dayOf(typeof now === 'number' || now instanceof Date ? new Date(now).toJSON() : now)
  if (!today) return null

  return { exactDay, today, ageDays: calendarAge(today, exactDay) }
}

export function publicationGroupKey(value, { now = Date.now(), timeZone } = {}) {
  const age = publicationAge(value, now, timeZone)
  if (!age) return { kind: 'undated', day: '' }
  const { exactDay: day, today, ageDays } = age
  if (ageDays === 0) return { kind: 'today', day: today }
  if (ageDays === 1) return { kind: 'yesterday', day }
  if (inFirstWeek(ageDays)) return { kind: 'day', day, ageDays }
  return { kind: 'earlier', day: '' }
}

let englishMonthDay

export function publicationStamp(value, { now = Date.now(), timeZone, locale = 'zh' } = {}) {
  const age = publicationAge(value, now, timeZone)
  if (!age) return null
  const { exactDay, today, ageDays } = age
  if (ageDays === 0) return { label: translate(locale, 'jobs.publishedToday'), exactDay, ageDays, isFresh: true }
  if (ageDays === 1) return { label: translate(locale, 'jobs.publishedYesterday'), exactDay, ageDays, isFresh: true }
  if (inFirstWeek(ageDays)) return { label: translate(locale, 'jobs.publishedDaysAgo', { days: ageDays }), exactDay, ageDays, isFresh: ageDays <= 3 }
  if (ageDays < 0 || exactDay.slice(0, 4) !== today.slice(0, 4)) {
    return { label: exactDay, exactDay, ageDays, isFresh: false }
  }
  let label
  if (normalizeLocale(locale) === 'en') {
    englishMonthDay ??= new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
    label = englishMonthDay.format(Date.parse(exactDay))
  } else label = exactDay.slice(5).replace('-', '/')
  return { label, exactDay, ageDays, isFresh: false }
}

export function sortByPublicationDay(rows = [], { timeZone, today } = {}) {
  const dayOf = publicationFormatter(timeZone)
  // Keep far-future dates with older posts so Earlier appears only once.
  // Stable ordering preserves recommendations within each day and the undated tail.
  return rows.map(row => {
    const exactDay = dayOf(row?.publishedAt)
    const age = today && exactDay ? calendarAge(today, exactDay) : null
    const recent = age !== null && inFirstWeek(age) ? 1 : 0
    const day = age === 0 && today ? today : exactDay
    return { row, day, recent }
  })
    .sort((a, b) => b.recent - a.recent || b.day.localeCompare(a.day))
    .map(({ row }) => row)
}

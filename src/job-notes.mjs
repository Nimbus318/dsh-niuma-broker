const nextId = () => (typeof globalThis?.crypto?.randomUUID === 'function'
  ? globalThis.crypto.randomUUID()
  : `note-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

export const JOB_NOTE_SLOTS = Object.freeze(['comp', 'place', 'schedule', 'team', 'level', 'concern'])
export const JOB_NOTE_SLOT_SET = new Set(JOB_NOTE_SLOTS)
export const INTERVIEW_OR_OFFER_STAGES = new Set([
  'invited',
  'interview_confirmed',
  'interview_completed',
  'offer_received',
  'offer_accepted',
  'started',
])

export const MAX_FACTS_PER_CALL = 3
export const MAX_SLOT_TEXT = 60
export const MAX_SAID_TEXT = 80
export const MAX_BODY_TEXT = 4000
export const MAX_LOG_ENTRIES = 10
export const UNKNOWN_COOLDOWN_MS = 14 * 86_400_000
export const ASKED_COOLDOWN_MS = 7 * 86_400_000

const FULLWIDTH_DIGITS_RE = /[０-９]/gu
const TOKEN_NUM_RE = /(\d+(?:\.\d+)?)\s*(万|[wWkK千])?/gu
const RANGE_SCALED_RE = /(\d+(?:\.\d+)?)\s*(?:[-~～至到—–]|and|to)\s*(\d+(?:\.\d+)?)\s*(万|[wWkK千])/giu
const MANUAL_COMP_RE = /^(?:(HK\$|S\$|US\$|RMB|CNY|USD|HKD|SGD|EUR|GBP|[$¥€£])\s*)?(\d+(?:\.\d+)?)(?:\s*[-~～到至—–]\s*(\d+(?:\.\d+)?))?\s*(万|[wWkK千])?\s*(?:[×xX*·]\s*(\d{1,2})(?!\.\d)(?:\s*(?:薪|个月|mo|months?))?(?!\s*%)|\s+(\d{1,2})(?!\.\d)\s*(?:薪|个月|mo|months?)(?![A-Za-z%]))/iu

const RUMOR_PREFIX_RE = /(?:^|[;；,，\s（(])(?:听说|heard)\s*[:：]/iu
const MULTI_CITY_SEP_RE = /[/、,，·|]+/u

const PLACE_KW_RE = /地点|城市|通勤|办公|远程|混合|location|city|commute|remote|hybrid|onsite/iu
const SCHEDULE_KW_RE = /作息|加班|大小周|双休|工时|值班|oncall|schedule|hours|overtime|wlb/iu
const TEAM_KW_RE = /团队|组里|汇报|业务线|老板|tl|team|org|manager|reporting|scope/iu
const LEVEL_KW_RE = /职级|定级|level|grade|band/iu

function toAsciiDigits(raw) {
  return String(raw || '').replace(FULLWIDTH_DIGITS_RE, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
}

function normalizeNumericText(raw) {
  return toAsciiDigits(raw).replace(/(?<=\d),(?=\d{3}(?!\d))/gu, '')
}

function unitScale(unit) {
  const u = String(unit || '').toLowerCase()
  if (u === 'k' || u === '千') return 1000
  if (u === 'w' || u === '万') return 10_000
  return 1
}

function roundNum(n) {
  return Math.round(n * 1_000_000) / 1_000_000
}

function cleanText(raw, maxLen) {
  return String(raw || '').replace(/[\r\n]+/gu, ' ').trim().slice(0, maxLen)
}

function cleanBody(raw) {
  return String(raw || '').slice(0, MAX_BODY_TEXT)
}

export function normalizeCurrency(raw = 'CNY') {
  const up = String(raw || '').trim().toUpperCase()
  if (!up || up === 'CNY' || up === 'RMB' || up === '¥' || up === '￥' || up === '元') return 'CNY'
  if (up === 'USD' || up === '$' || up === 'US$') return 'USD'
  if (up === 'HKD' || up === 'HK$') return 'HKD'
  if (up === 'SGD' || up === 'S$') return 'SGD'
  if (up === 'EUR' || up === '€') return 'EUR'
  if (up === 'GBP' || up === '£') return 'GBP'
  return up.slice(0, 8)
}

function currencySymbol(currency = 'CNY') {
  if (currency === 'USD') return '$'
  if (currency === 'HKD') return 'HK$'
  if (currency === 'SGD') return 'S$'
  if (currency === 'EUR') return '€'
  if (currency === 'GBP') return '£'
  return '¥'
}

export function isRumorText(text) {
  return RUMOR_PREFIX_RE.test(String(text || '').trim())
}

/**
 * Extract all numeric magnitudes spoken in a user quote, accounting for k/w/万/千
 * units as well as range shorthand like "35 到 40k".
 */
export function extractGroundedNumbers(said) {
  const text = normalizeNumericText(said)
  const nums = new Set()
  if (!text.trim()) return nums

  for (const m of text.matchAll(TOKEN_NUM_RE)) {
    const val = Number(m[1])
    if (!Number.isFinite(val) || val <= 0) continue
    nums.add(roundNum(val))
    const scale = unitScale(m[2])
    if (scale > 1) nums.add(roundNum(val * scale))
  }

  for (const m of text.matchAll(RANGE_SCALED_RE)) {
    const lo = Number(m[1])
    const hi = Number(m[2])
    const scale = unitScale(m[3])
    if (Number.isFinite(lo) && lo > 0 && scale > 1) nums.add(roundNum(lo * scale))
    if (Number.isFinite(hi) && hi > 0 && scale > 1) nums.add(roundNum(hi * scale))
  }

  return nums
}

function numberMatchesGrounded(n, grounded) {
  if (!Number.isFinite(n) || n <= 0) return false
  return grounded.has(roundNum(n))
}

/**
 * Verify every numeric literal in formatted slot `text` is grounded in `said`.
 */
export function verifyTextNumbersInSaid(text, said) {
  const normSaid = normalizeNumericText(said)
  if (!normSaid.trim()) return false
  const grounded = extractGroundedNumbers(normSaid)
  const normText = normalizeNumericText(text)

  const candidates = []
  const remainder = normText.replace(RANGE_SCALED_RE, (_full, a, b, unit) => {
    const lo = Number(a)
    const hi = Number(b)
    const scale = unitScale(unit)
    if (Number.isFinite(lo) && lo > 0 && scale > 1) candidates.push(roundNum(lo * scale))
    if (Number.isFinite(hi) && hi > 0 && scale > 1) candidates.push(roundNum(hi * scale))
    return ' '
  })
  for (const m of remainder.matchAll(TOKEN_NUM_RE)) {
    const val = Number(m[1])
    if (!Number.isFinite(val) || val <= 0) continue
    const scale = unitScale(m[2])
    candidates.push(scale > 1 ? roundNum(val * scale) : roundNum(val))
  }
  if (candidates.length === 0) return true
  if (grounded.size === 0) return false
  return candidates.every(c => numberMatchesGrounded(c, grounded))
}

/**
 * Validate model-extracted `parsed` comp object against numbers grounded in `said`.
 * Drops `parsed` completely (returns null) if any numeric field fails grounding.
 */
export function validateParsedComp(parsed, said) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const grounded = extractGroundedNumbers(said)
  const fields = ['monthlyMin', 'monthlyMax', 'months', 'annualMin', 'annualMax']
  const clean = { currency: normalizeCurrency(parsed.currency || 'CNY') }
  let hasNumeric = false

  for (const key of fields) {
    const raw = parsed[key]
    if (raw === undefined || raw === null || raw === '') continue
    const num = Number(raw)
    if (!Number.isFinite(num) || num <= 0) return null
    if (key === 'months' && (num < 1 || num > 36)) return null
    if (!numberMatchesGrounded(num, grounded)) return null
    clean[key] = roundNum(num)
    hasNumeric = true
  }

  if (!hasNumeric) return null
  if (clean.monthlyMin && clean.monthlyMax && clean.monthlyMax < clean.monthlyMin) return null
  if (clean.annualMin && clean.annualMax && clean.annualMax < clean.annualMin) return null
  return clean
}

const ANNUAL_COMP_LABEL_RE = /年薪|年包|总包|annual|yearly|\/\s*(?:yr|year)\b/iu

/**
 * Deterministic parser for manual comp strings (e.g. "35-40k×15", "42k*15薪", "30-50K·15薪").
 * Requires explicit monthly number AND explicit month count (12..24); never guesses months
 * and never multiplies annual-labeled figures by a month count.
 */
export function parseManualCompText(text) {
  const norm = normalizeNumericText(String(text || '').trim())
  if (!norm || ANNUAL_COMP_LABEL_RE.test(norm)) return null
  const m = MANUAL_COMP_RE.exec(norm)
  if (!m) return null
  const currency = normalizeCurrency(m[1] || 'CNY')
  const rawMin = Number(m[2])
  const rawMax = m[3] ? Number(m[3]) : rawMin
  const unit = m[4] || ''
  const months = Number(m[5] || m[6])
  if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax) || !Number.isInteger(months)) return null
  if (months < 12 || months > 24 || rawMax < rawMin) return null
  if ((unit === '万' || unit.toLowerCase() === 'w') && rawMin >= 15) return null
  let scale = unitScale(unit)
  if (scale === 1 && rawMin < 200) {
    // Require explicit k/w/万 unit for ambiguous small numbers unless raw salary >= 200
    return null
  }
  if (scale === 1 && rawMin >= 200 && rawMin < 1000) scale = 1
  return {
    currency,
    monthlyMin: roundNum(rawMin * scale),
    monthlyMax: roundNum(rawMax * scale),
    months,
  }
}

function formatWanNum(val) {
  const wan = Math.round((val / 10_000) * 10) / 10
  return Number.isInteger(wan) ? String(wan) : String(wan)
}

function formatKNum(val) {
  const k = Math.round((val / 1000) * 10) / 10
  return `${k}k`
}

/**
 * Strict pure-cash annual estimate: ONLY `monthly * months` with single native currency.
 * Zero FX conversion, zero RSU/equity/bonus assumptions.
 */
export function estimateAnnualCash(parsed, locale = 'zh') {
  if (!parsed || typeof parsed !== 'object') return ''
  const lo = Number(parsed.monthlyMin)
  const hi = Number(parsed.monthlyMax || parsed.monthlyMin)
  const months = Number(parsed.months)
  if (!Number.isFinite(lo) || lo <= 0 || !Number.isFinite(months) || months < 1 || months > 36) return ''
  const annualLo = lo * months
  const annualHi = (Number.isFinite(hi) && hi >= lo ? hi : lo) * months
  const currency = normalizeCurrency(parsed.currency || 'CNY')
  const isEn = String(locale || '').toLowerCase().startsWith('en')

  if (currency === 'CNY') {
    if (isEn) {
      const span = annualHi > annualLo ? `${formatKNum(annualLo)}–${formatKNum(annualHi)}` : formatKNum(annualLo)
      return `¥${span}/yr cash`
    }
    const span = annualHi > annualLo ? `${formatWanNum(annualLo)}–${formatWanNum(annualHi)}` : formatWanNum(annualLo)
    return `${span} 万/年现金`
  }

  const sym = currencySymbol(currency)
  const span = annualHi > annualLo ? `${formatKNum(annualLo)}–${formatKNum(annualHi)}` : formatKNum(annualLo)
  return isEn ? `${sym}${span}/yr cash` : `${sym}${span}/年现金`
}

export function estimateAnnualCashFromJd(jdSalaryHint, locale = 'zh') {
  const parsed = parseManualCompText(jdSalaryHint)
  return parsed ? estimateAnnualCash(parsed, locale) : ''
}

function normalizeSlotEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const text = cleanText(raw.text, MAX_SLOT_TEXT)
  const status = raw.status === 'unknown' ? 'unknown' : ''
  if (!text && !status) return null
  const source = raw.source === 'manual' ? 'manual' : 'chat'
  const said = cleanText(raw.said, MAX_SAID_TEXT)
  const at = typeof raw.at === 'string' && raw.at.trim() ? raw.at.trim() : ''
  const parsed = source === 'manual'
    ? parseManualCompText(text)
    : (said ? validateParsedComp(raw.parsed, said) : null)
  return {
    text,
    source,
    at,
    ...(said ? { said } : {}),
    ...(status ? { status } : {}),
    ...(parsed ? { parsed } : {}),
  }
}

function normalizePendingSuggestion(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const text = cleanText(raw.text, MAX_SLOT_TEXT)
  const said = cleanText(raw.said, MAX_SAID_TEXT)
  if (!text || !said) return null
  const parsed = validateParsedComp(raw.parsed, said)
  return {
    text,
    said,
    at: typeof raw.at === 'string' ? raw.at : '',
    ...(parsed ? { parsed } : {}),
  }
}

export function hasUserJobNote(entry) {
  if (!entry || typeof entry !== 'object') return false
  if (String(entry.body || '').trim()) return true
  const slots = entry.slots && typeof entry.slots === 'object' ? entry.slots : {}
  return JOB_NOTE_SLOTS.some(s => Boolean(slots[s]?.text || slots[s]?.status))
}

function normalizeJobNoteEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const slots = {}
  const rawSlots = raw.slots && typeof raw.slots === 'object' ? raw.slots : {}
  for (const key of JOB_NOTE_SLOTS) {
    const clean = normalizeSlotEntry(rawSlots[key])
    if (clean) slots[key] = clean
  }
  const pendingSuggestions = {}
  const rawPending = raw.pendingSuggestions && typeof raw.pendingSuggestions === 'object' ? raw.pendingSuggestions : {}
  for (const key of JOB_NOTE_SLOTS) {
    const clean = normalizePendingSuggestion(rawPending[key])
    if (clean) pendingSuggestions[key] = clean
  }
  const body = cleanBody(raw.body)
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : ''
  const askedAt = {}
  if (raw.askedAt && typeof raw.askedAt === 'object') {
    for (const key of JOB_NOTE_SLOTS) {
      if (typeof raw.askedAt[key] === 'string' && raw.askedAt[key]) askedAt[key] = raw.askedAt[key]
    }
  }
  const log = (Array.isArray(raw.log) ? raw.log : [])
    .filter(item => item && typeof item === 'object' && (JOB_NOTE_SLOT_SET.has(item.slot) || item.slot === 'body'))
    .slice(-MAX_LOG_ENTRIES)
    .map(item => (item.slot === 'body' ? {
      id: String(item.id || nextId()),
      ...(item.txId ? { txId: String(item.txId) } : {}),
      ...(Number.isInteger(item.txSize) && item.txSize > 1 ? { txSize: item.txSize } : {}),
      slot: 'body',
      prevBody: cleanBody(item.prevBody),
      nextBody: cleanBody(item.nextBody),
      source: 'manual',
      at: typeof item.at === 'string' ? item.at : '',
    } : {
      id: String(item.id || nextId()),
      ...(item.txId ? { txId: String(item.txId) } : {}),
      ...(Number.isInteger(item.txSize) && item.txSize > 1 ? { txSize: item.txSize } : {}),
      slot: item.slot,
      prev: item.prev ? normalizeSlotEntry(item.prev) : null,
      next: item.next ? normalizeSlotEntry(item.next) : null,
      source: item.source === 'manual' ? 'manual' : 'chat',
      at: typeof item.at === 'string' ? item.at : '',
    }))

  if (
    Object.keys(slots).length === 0
    && !body
    && log.length === 0
    && Object.keys(askedAt).length === 0
    && Object.keys(pendingSuggestions).length === 0
  ) {
    return null
  }
  return { slots, body, updatedAt, log, askedAt, pendingSuggestions }
}

export function normalizeJobNotesMap(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [jobId, entry] of Object.entries(raw)) {
    const cleanId = String(jobId || '').trim()
    if (!cleanId) continue
    const cleanEntry = normalizeJobNoteEntry(entry)
    if (cleanEntry) out[cleanId] = cleanEntry
  }
  return out
}

function cloneEntry(entry) {
  if (!entry) return { slots: {}, body: '', updatedAt: '', log: [], askedAt: {}, pendingSuggestions: {} }
  return {
    slots: { ...(entry.slots || {}) },
    body: String(entry.body || ''),
    updatedAt: String(entry.updatedAt || ''),
    log: Array.isArray(entry.log) ? [...entry.log] : [],
    askedAt: { ...(entry.askedAt || {}) },
    pendingSuggestions: { ...(entry.pendingSuggestions || {}) },
  }
}

function appendLog(entry, item) {
  return [...(entry.log || []), item].slice(-MAX_LOG_ENTRIES)
}

function sameSlotMeaning(a, b) {
  if (!a || !b) return false
  return cleanText(a.text, MAX_SLOT_TEXT) === cleanText(b.text, MAX_SLOT_TEXT)
    && (a.status || '') === (b.status || '')
}

function sameSlotState(a, b) {
  if (!a && !b) return true
  if (!a || !b) return false
  return sameSlotMeaning(a, b) && (a.source || 'chat') === (b.source || 'chat')
}

function saidMatchesUserTexts(said, compactedUserTexts) {
  if (!Array.isArray(compactedUserTexts)) return true
  const compactSaid = toAsciiDigits(said).replace(/\s+/gu, '').toLowerCase()
  if (compactSaid.length < 2) return false
  return compactedUserTexts.some(msg => msg.includes(compactSaid))
}

/**
 * Apply conversational facts from DSH model to `notesMap[jobId]`.
 * Auto-writes grounded user facts; protects existing `manual` slots via `pendingSuggestions`.
 */
export function applyChatJobFacts(
  notesMap,
  jobId,
  facts = [],
  nowIso = new Date().toISOString(),
  { userTexts = null } = {},
) {
  const id = String(jobId || '').trim()
  if (!id) throw new Error('Missing jobId.')
  const list = (Array.isArray(facts) ? facts : []).slice(0, MAX_FACTS_PER_CALL)
  if (list.length === 0) throw new Error('At least one fact is required.')

  const compactedUsers = Array.isArray(userTexts)
    ? userTexts.map(t => toAsciiDigits(t).replace(/\s+/gu, '').toLowerCase()).filter(Boolean)
    : null

  const nextMap = { ...(notesMap || {}) }
  const entry = cloneEntry(nextMap[id])
  const txId = nextId()
  const applied = []
  const pendingConfirmations = []
  const rejected = []

  for (const fact of list) {
    const slot = String(fact?.slot || '').trim()
    if (!JOB_NOTE_SLOT_SET.has(slot)) {
      rejected.push({ slot, reason: 'invalid_slot' })
      continue
    }
    const said = cleanText(fact?.said, MAX_SAID_TEXT)
    if (!said) {
      rejected.push({ slot, reason: 'missing_said' })
      continue
    }
    if (compactedUsers && !saidMatchesUserTexts(said, compactedUsers)) {
      rejected.push({ slot, reason: 'unverified_said' })
      continue
    }
    const isUnknown = fact?.status === 'unknown'
    let text = cleanText(fact?.text, MAX_SLOT_TEXT)
    if (isUnknown && !text) text = '暂未谈薪 / 不清楚'
    if (!text) {
      rejected.push({ slot, reason: 'empty_text' })
      continue
    }
    if (!verifyTextNumbersInSaid(text, said)) {
      rejected.push({ slot, reason: 'ungrounded_number' })
      continue
    }

    const parsed = !isUnknown && slot === 'comp' ? validateParsedComp(fact?.parsed, said) : null
    const nextSlot = {
      text,
      source: 'chat',
      at: nowIso,
      said,
      ...(isUnknown ? { status: 'unknown' } : {}),
      ...(parsed ? { parsed } : {}),
    }

    const prevSlot = entry.slots[slot] ?? null
    if (prevSlot && prevSlot.source === 'manual') {
      if (isUnknown || sameSlotMeaning(prevSlot, nextSlot)) {
        continue
      }
      entry.pendingSuggestions[slot] = {
        text,
        said,
        at: nowIso,
        ...(parsed ? { parsed } : {}),
      }
      entry.updatedAt = nowIso
      pendingConfirmations.push({ slot, text })
      continue
    }

    if (prevSlot && sameSlotMeaning(prevSlot, nextSlot)) {
      delete entry.pendingSuggestions[slot]
      continue
    }

    const logId = nextId()
    entry.slots[slot] = nextSlot
    delete entry.pendingSuggestions[slot]
    entry.log = appendLog(entry, {
      id: logId,
      txId,
      slot,
      prev: prevSlot,
      next: nextSlot,
      source: 'chat',
      at: nowIso,
    })
    entry.updatedAt = nowIso
    applied.push({ slot, text, status: nextSlot.status || '', logId })
  }

  if (applied.length > 1) {
    for (const item of entry.log) {
      if (item.txId === txId) item.txSize = applied.length
    }
  }

  const normalized = normalizeJobNoteEntry(entry)
  if (normalized) nextMap[id] = normalized
  else delete nextMap[id]

  return {
    nextMap,
    txId: applied.length > 0 ? txId : '',
    logIds: applied.map(a => a.logId),
    applied,
    pendingConfirmations,
    rejected,
    latestLogId: applied.at(-1)?.logId || '',
  }
}

/**
 * Manual edit from UI (slot edit/clear or freeform body update).
 */
export function updateManualJobNote(
  notesMap,
  jobId,
  { slot = '', text = '', clear = false, body = undefined } = {},
  nowIso = new Date().toISOString(),
) {
  const id = String(jobId || '').trim()
  if (!id) throw new Error('Missing jobId.')
  const nextMap = { ...(notesMap || {}) }
  const entry = cloneEntry(nextMap[id])
  let logId = ''

  if (typeof body === 'string') {
    const prevBody = entry.body
    const nextBody = cleanBody(body)
    if (nextBody !== prevBody) {
      logId = nextId()
      entry.body = nextBody
      entry.log = appendLog(entry, { id: logId, slot: 'body', prevBody, nextBody, source: 'manual', at: nowIso })
      entry.updatedAt = nowIso
    }
  }

  if (slot) {
    if (!JOB_NOTE_SLOT_SET.has(slot)) throw new Error(`Unsupported note slot: ${slot}`)
    const prevSlot = entry.slots[slot] ?? null
    const cleaned = clear ? '' : cleanText(text, MAX_SLOT_TEXT)
    if (!cleaned) {
      if (prevSlot) {
        logId = nextId()
        delete entry.slots[slot]
        delete entry.pendingSuggestions[slot]
        entry.log = appendLog(entry, { id: logId, slot, prev: prevSlot, next: null, source: 'manual', at: nowIso })
        entry.updatedAt = nowIso
      }
    } else {
      const parsed = slot === 'comp' ? parseManualCompText(cleaned) : null
      const nextSlot = {
        text: cleaned,
        source: 'manual',
        at: nowIso,
        ...(parsed ? { parsed } : {}),
      }
      delete entry.pendingSuggestions[slot]
      if (!sameSlotMeaning(prevSlot, nextSlot) || prevSlot?.source !== 'manual') {
        logId = nextId()
        entry.slots[slot] = nextSlot
        entry.log = appendLog(entry, { id: logId, slot, prev: prevSlot, next: nextSlot, source: 'manual', at: nowIso })
        entry.updatedAt = nowIso
      }
    }
  }

  const normalized = normalizeJobNoteEntry(entry)
  if (normalized) nextMap[id] = normalized
  else delete nextMap[id]

  return { nextMap, note: nextMap[id] ?? null, logId }
}

/**
 * Accept or dismiss a chat suggestion on a manually-edited slot.
 */
export function resolvePendingSuggestion(
  notesMap,
  jobId,
  slot,
  accept,
  nowIso = new Date().toISOString(),
  { expectedAt = '', expectedText = '' } = {},
) {
  const id = String(jobId || '').trim()
  if (!id || !JOB_NOTE_SLOT_SET.has(slot)) throw new Error('Invalid job note suggestion target.')
  const nextMap = { ...(notesMap || {}) }
  const entry = cloneEntry(nextMap[id])
  const pending = entry.pendingSuggestions[slot]
  if (!pending) return { nextMap, note: nextMap[id] ?? null, resolved: false }
  if ((expectedAt && pending.at !== expectedAt) || (expectedText && pending.text !== expectedText)) {
    return { nextMap, note: nextMap[id] ?? null, resolved: false, stale: true }
  }

  delete entry.pendingSuggestions[slot]
  if (accept) {
    const prevSlot = entry.slots[slot] ?? null
    const nextSlot = {
      text: pending.text,
      source: 'manual',
      at: nowIso,
      said: pending.said,
      ...(pending.parsed ? { parsed: pending.parsed } : {}),
    }
    entry.slots[slot] = nextSlot
    entry.log = appendLog(entry, { id: nextId(), slot, prev: prevSlot, next: nextSlot, source: 'manual', at: nowIso })
    entry.updatedAt = nowIso
  }

  const normalized = normalizeJobNoteEntry(entry)
  if (normalized) nextMap[id] = normalized
  else delete nextMap[id]
  return { nextMap, note: nextMap[id] ?? null, resolved: true, accepted: Boolean(accept) }
}

/**
 * Undo a transaction (`txId`) or single change (`logId`, `slot`, or latest log entry).
 * When targeting an explicit `txId`/`logId`, refuses cleanly with `{ undone: false, stale: true }`
 * if a later edit modified any of those slots.
 */
export function undoJobNote(notesMap, jobId, { txId = '', logId = '', slot = '' } = {}, nowIso = new Date().toISOString()) {
  const id = String(jobId || '').trim()
  if (!id) throw new Error('Missing jobId.')
  const nextMap = { ...(notesMap || {}) }
  const existing = nextMap[id]
  if (!existing || !Array.isArray(existing.log) || existing.log.length === 0) {
    return { nextMap, undone: false, note: existing ?? null }
  }
  const entry = cloneEntry(existing)
  let indices = []
  const explicitTarget = Boolean(txId || logId)
  if (txId) {
    for (let i = 0; i < entry.log.length; i += 1) {
      if (entry.log[i].txId === txId) indices.push(i)
    }
  } else if (logId) {
    const idx = entry.log.findIndex(item => item.id === logId)
    if (idx >= 0) indices = [idx]
  } else if (slot) {
    for (let i = entry.log.length - 1; i >= 0; i -= 1) {
      if (entry.log[i].slot === slot) { indices = [i]; break }
    }
  } else {
    indices = [entry.log.length - 1]
  }
  if (indices.length === 0) return { nextMap, undone: false, note: existing }
  if (txId) {
    const expectedSize = Math.max(1, Number(entry.log[indices[0]]?.txSize || 1))
    if (indices.length < expectedSize) {
      return { nextMap, undone: false, stale: true, note: existing }
    }
  }

  const targetSet = new Set(indices)
  if (explicitTarget) {
    for (const idx of indices) {
      const item = entry.log[idx]
      for (let k = idx + 1; k < entry.log.length; k += 1) {
        if (!targetSet.has(k) && entry.log[k].slot === item.slot) {
          return { nextMap, undone: false, stale: true, note: existing }
        }
      }
      if (item.slot === 'body') {
        if (entry.body !== cleanBody(item.nextBody)) {
          return { nextMap, undone: false, stale: true, note: existing }
        }
      } else if (!sameSlotState(entry.slots[item.slot] ?? null, item.next)) {
        return { nextMap, undone: false, stale: true, note: existing }
      }
    }
  }

  const restoredSlots = []
  for (let i = indices.length - 1; i >= 0; i -= 1) {
    const [target] = entry.log.splice(indices[i], 1)
    if (target.slot === 'body') {
      entry.body = cleanBody(target.prevBody)
    } else {
      if (target.prev) entry.slots[target.slot] = target.prev
      else delete entry.slots[target.slot]
      delete entry.pendingSuggestions[target.slot]
    }
    restoredSlots.push(target.slot)
  }
  entry.updatedAt = nowIso

  const normalized = normalizeJobNoteEntry(entry)
  if (normalized) nextMap[id] = normalized
  else delete nextMap[id]

  return {
    nextMap,
    undone: true,
    restoredSlot: restoredSlots[restoredSlots.length - 1] || '',
    restoredSlots,
    note: nextMap[id] ?? null,
  }
}

export function deleteJobNote(notesMap, jobId) {
  const id = String(jobId || '').trim()
  if (!id || !notesMap || !Object.hasOwn(notesMap, id)) return notesMap || {}
  const nextMap = { ...notesMap }
  delete nextMap[id]
  return nextMap
}

export function pruneJobNotes(notesMap, validJobIds) {
  if (!notesMap || typeof notesMap !== 'object') return {}
  const keepSet = validJobIds instanceof Set ? validJobIds : new Set(validJobIds || [])
  let changed = false
  const out = {}
  for (const [id, entry] of Object.entries(notesMap)) {
    if (keepSet.has(id)) out[id] = entry
    else changed = true
  }
  return changed ? out : notesMap
}

function isWithinMs(iso, nowMs, windowMs) {
  if (!iso) return false
  const t = Date.parse(iso)
  return Number.isFinite(t) && (nowMs - t) < windowMs
}

function splitCities(location) {
  return String(location || '')
    .split(MULTI_CITY_SEP_RE)
    .map(s => s.trim())
    .filter(Boolean)
}

/**
 * Deterministic `askable` gap calculation (zero questionnaires):
 * - `comp`: only if at least one compared job is interviewing or has an offer,
 *   the job's JD omits salary, user note has no comp, no `unknown` within 14d, no `askedAt` within 7d.
 * - `place`: when compared cities differ or a job lists multiple cities, and `place` note is empty.
 * - `schedule`/`team`/`level`: ONLY if `criteria` indicates the user raised that topic.
 */
export function computeAskableForJobs(jobs = [], notesMap = {}, { nowMs = Date.now(), criteria = '' } = {}) {
  const list = Array.isArray(jobs) ? jobs : []
  const askableByJobId = {}
  const anyInterviewOrOffer = list.some(j => INTERVIEW_OR_OFFER_STAGES.has(j?.stage))
  const allCities = new Set()
  let anyMultiCity = false
  for (const j of list) {
    const cities = splitCities(j?.location)
    if (cities.length > 1) anyMultiCity = true
    for (const c of cities) allCities.add(c.toLowerCase())
  }
  const locationDiffersOrMulti = anyMultiCity || allCities.size > 1
  const critText = String(criteria || '').trim()

  for (const j of list) {
    if (!j?.id) continue
    const note = notesMap?.[j.id] || null
    const slots = note?.slots || {}
    const askedAt = note?.askedAt || {}
    const items = []

    const compSlot = slots.comp
    const hasKnownComp = Boolean(compSlot?.text && compSlot.status !== 'unknown')
    const unknownFresh = compSlot?.status === 'unknown' && isWithinMs(compSlot.at, nowMs, UNKNOWN_COOLDOWN_MS)
    if (
      anyInterviewOrOffer
      && INTERVIEW_OR_OFFER_STAGES.has(j.stage)
      && !j.salaryHint
      && !hasKnownComp
      && !unknownFresh
      && !isWithinMs(askedAt.comp, nowMs, ASKED_COOLDOWN_MS)
    ) {
      items.push('comp')
    }

    if (locationDiffersOrMulti && !slots.place?.text && !isWithinMs(askedAt.place, nowMs, ASKED_COOLDOWN_MS)) {
      items.push('place')
    }

    if (critText && SCHEDULE_KW_RE.test(critText) && !slots.schedule?.text && !isWithinMs(askedAt.schedule, nowMs, ASKED_COOLDOWN_MS)) {
      items.push('schedule')
    }
    if (critText && TEAM_KW_RE.test(critText) && !slots.team?.text && !isWithinMs(askedAt.team, nowMs, ASKED_COOLDOWN_MS)) {
      items.push('team')
    }
    if (critText && LEVEL_KW_RE.test(critText) && !slots.level?.text && !isWithinMs(askedAt.level, nowMs, ASKED_COOLDOWN_MS)) {
      items.push('level')
    }
    if (critText && PLACE_KW_RE.test(critText) && !items.includes('place') && !slots.place?.text && !isWithinMs(askedAt.place, nowMs, ASKED_COOLDOWN_MS)) {
      items.push('place')
    }

    askableByJobId[j.id] = items
  }

  const allMissingSalary = list.length > 0 && list.every(j => {
    const comp = notesMap?.[j.id]?.slots?.comp
    return !j.salaryHint && !(comp?.text && comp.status !== 'unknown')
  })

  return {
    askableByJobId,
    preInterviewSalaryHint: !anyInterviewOrOffer && allMissingSalary,
  }
}

export function recordAskedSlots(notesMap, askableByJobId = {}, nowIso = new Date().toISOString()) {
  const entries = Object.entries(askableByJobId || {}).filter(([, list]) => Array.isArray(list) && list.length > 0)
  if (entries.length === 0) return notesMap || {}
  const nextMap = { ...(notesMap || {}) }
  for (const [jobId, slots] of entries) {
    const entry = cloneEntry(nextMap[jobId])
    for (const s of slots) {
      if (JOB_NOTE_SLOT_SET.has(s)) entry.askedAt[s] = nowIso
    }
    nextMap[jobId] = entry
  }
  return nextMap
}

export function buildCompView(noteEntry, jdSalaryHint = '', locale = 'zh') {
  const compSlot = noteEntry?.slots?.comp || null
  const pendingSuggestion = noteEntry?.pendingSuggestions?.comp || null
  const mine = compSlot && compSlot.status !== 'unknown' ? compSlot.text : ''
  const rawUnknown = compSlot?.status === 'unknown' ? (compSlot.text || '') : ''
  const unknownNote = rawUnknown
    && (compSlot.source === 'manual' || !/\d/.test(toAsciiDigits(rawUnknown)) || verifyTextNumbersInSaid(rawUnknown, compSlot.said || ''))
    ? rawUnknown
    : ''
  const mineCash = compSlot && compSlot.status !== 'unknown' && compSlot.parsed
    ? estimateAnnualCash(compSlot.parsed, locale)
    : ''
  const jd = String(jdSalaryHint || '').trim()
  const jdCash = jd ? estimateAnnualCashFromJd(jd, locale) : ''
  return {
    jd,
    jdCash,
    mine,
    unknownNote,
    mineSource: compSlot?.source || '',
    mineAt: compSlot?.at || '',
    mineCash,
    status: compSlot?.status || (mine ? 'known' : jd ? 'jd' : ''),
    rumor: Boolean((mine && isRumorText(mine)) || (unknownNote && isRumorText(unknownNote))),
    pendingSuggestion,
  }
}

export function listFilledNoteSlots(noteEntry) {
  if (!noteEntry?.slots) return []
  const out = []
  for (const slot of JOB_NOTE_SLOTS) {
    const entry = noteEntry.slots[slot]
    const pending = noteEntry.pendingSuggestions?.[slot] || null
    if (!entry && !pending) continue
    out.push({
      slot,
      text: entry?.text || '',
      source: entry?.source || 'chat',
      at: entry?.at || '',
      status: entry?.status || '',
      said: entry?.said || '',
      parsed: entry?.parsed || null,
      rumor: Boolean(entry?.text && isRumorText(entry.text)),
      pendingSuggestion: pending,
    })
  }
  return out
}

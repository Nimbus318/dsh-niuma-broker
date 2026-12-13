import { normalizeJobCategories } from './job-categories.mjs'
import { PLACE_RULES, resolveCityTokenToId } from './location-normalize.mjs'

export const REMOTE_CITY_ALIASES = new Set(['远程', 'remote', '居家办公'])

export const CITY_ALIAS_GROUPS = [
  ...PLACE_RULES.map(rule => {
    const out = []
    const seen = new Set()
    const push = val => {
      if (typeof val !== 'string') return
      const low = val.trim().toLowerCase()
      if (!low || seen.has(low)) return
      seen.add(low)
      out.push(low)
    }
    push(rule.addToken)
    push(rule.zh)
    push(rule.en)
    for (const a of rule.aliases || []) push(a)
    if (rule.id === 'hongkong') push('九龙')
    return out
  }),
  ['远程', 'remote', '居家办公'],
]

const ALL_CITY_ALIASES = [...new Set(CITY_ALIAS_GROUPS.flat())].sort((a, b) => b.length - a.length)

const NEGATION_OR_QUALIFIER_RE = /(?:不考虑|不要|不去|不想去|暂不|排除|除了|非|避免|别推|不看|出差|常驻外|外派|not\s+|no\s+|except\s+|exclude\s+|avoid\s+)/iu
const PAST_HISTORY_CITY_RE = /(?:以前|之前|此前|曾经|曾在|过去|原先|worked|lived|previously|formerly)/iu
const POSITIVE_STAY_PREFIX_RE = /^(?:想留|想在|只在|只看|意向|目标|期望|寻找|在|去|到|找|看|优先|base|based\s+in|in|at|for|looking\s+for|seeking|prefer|want|target)\s*/iu

const ENGLISH_REMOTE_COMPOUND_NOUN_RE = /^(?:sensing|control|desktop|access|monitoring|patient|operation|operations|robotics|vehicle|surgery|telemetry|support|deployment|assist|assistance)\b/iu

export function containsCityToken(textLower, alias) {
  if (alias === '九龙') return /九龙(?!(?:坡|湖|山|镇|村|关))/u.test(textLower)
  if (alias === 'remote') {
    return /\bremote(?!\s+(?:sensing|control|desktop|access|monitoring|patient|operation|operations|robotics|vehicle|surgery|telemetry|support|deployment|assist|assistance)\b)(?![a-z0-9])/iu.test(textLower)
  }
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  if (/^[a-z]/iu.test(alias)) {
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'iu').test(textLower)
  }
  return textLower.includes(alias)
}

export function canonicalCityToken(rawToken = '') {
  const clean = String(rawToken || '').trim().slice(0, 48).replace(/市$/u, '').trim()
  if (!clean) return ''
  const low = clean.toLowerCase()
  const group = CITY_ALIAS_GROUPS.find(g => g.includes(low))
  return group ? group[0] : clean
}

export function isRemoteAlias(rawToken = '') {
  const low = String(rawToken || '').trim().toLowerCase()
  return REMOTE_CITY_ALIASES.has(low) || canonicalCityToken(low) === '远程'
}

export function normalizeTargetCitiesPatch(rawList) {
  if (!Array.isArray(rawList)) throw new Error('目标城市列表格式无效。')
  if (rawList.length > 24) throw new Error('最多同时保存 24 个目标城市。')
  const out = []
  const seenKeys = new Set()
  for (const item of rawList) {
    if (typeof item !== 'string') throw new Error('目标城市必须为字符串。')
    const clean = item.trim().slice(0, 48).replace(/市$/u, '').trim()
    if (!clean) continue
    const canonical = canonicalCityToken(clean)
    const key = canonical.toLowerCase()
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    out.push(clean)
  }
  return out
}

export function addCityToList(cities = [], cityToken = '') {
  const clean = String(cityToken || '').trim().slice(0, 48).replace(/市$/u, '').trim()
  if (!clean) return normalizeTargetCitiesPatch(Array.isArray(cities) ? cities : [])
  return normalizeTargetCitiesPatch([...(Array.isArray(cities) ? cities : []), clean])
}

export function removeCityFromList(cities = [], cityToken = '') {
  const clean = String(cityToken || '').trim().replace(/市$/u, '').trim().toLowerCase()
  const targetGroup = CITY_ALIAS_GROUPS.find(g => g.includes(clean))
  const removeSet = new Set(targetGroup || (clean ? [clean] : []))
  return (Array.isArray(cities) ? cities : []).filter(item => {
    const low = String(item || '').trim().replace(/市$/u, '').trim().toLowerCase()
    return Boolean(low) && !removeSet.has(low)
  })
}

export function applyTargetCitiesConfigPatch(baseCities = [], patch = {}, nextCities = null) {
  let out = Array.isArray(nextCities) ? nextCities : (Array.isArray(baseCities) ? baseCities : [])
  if (typeof patch?.targetCityAdd === 'string') out = addCityToList(out, patch.targetCityAdd)
  if (typeof patch?.targetCityRemove === 'string') out = removeCityFromList(out, patch.targetCityRemove)
  return normalizeTargetCitiesPatch(out)
}

export function emptySearchIntent() {
  return {
    version: 1,
    roleSummary: '',
    jobCategories: [],
    searchTerms: [],
    includeCities: [],
    excludeCities: [],
    remotePolicy: 'unset',
    workModes: [],
    targetSeniority: null,
    migrationPendingReview: false,
    migrationNotes: [],
  }
}

function normalizeCitySet(raw = []) {
  const out = []
  const seen = new Set()
  for (const item of Array.isArray(raw) ? raw : []) {
    const canon = canonicalCityToken(item)
    if (!canon) continue
    const key = canon.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(canon)
  }
  return out
}

function normalizeSearchTerms(raw = []) {
  const out = []
  const seen = new Set()
  for (const item of Array.isArray(raw) ? raw : []) {
    const clean = String(item || '').trim().slice(0, 100)
    if (!clean) continue
    const low = clean.toLowerCase()
    if (seen.has(low)) continue
    seen.add(low)
    out.push(clean)
  }
  return out.slice(0, 24)
}

const CLAUSE_SPLIT_RE = /[,，。；;!\n]+/u
const TOKEN_SPLIT_RE = /[/|、\s和与及或]+/u

function isAmbiguousCityContext(clause = '') {
  return /(?:业务群|事业群|事业部|部门|分公司|子公司|办事处)/u.test(clause)
}

function analyzeGoalClauses(goalText) {
  const cleanGoal = String(goalText || '').trim()
  if (!cleanGoal) {
    return { cities: [], remoteAllowed: false, reviewNotes: [] }
  }

  const positiveCities = []
  let remoteAllowed = false
  const reviewNotes = []
  const clauses = cleanGoal.split(CLAUSE_SPLIT_RE).map(c => c.trim()).filter(Boolean)

  for (const clause of clauses) {
    const lowClause = clause.toLowerCase()
    const matchedInClause = []
    for (const alias of ALL_CITY_ALIASES) {
      if (!containsCityToken(lowClause, alias)) continue
      const canon = canonicalCityToken(alias)
      if (!matchedInClause.includes(canon)) matchedInClause.push(canon)
    }
    if (matchedInClause.length === 0) continue

    if (NEGATION_OR_QUALIFIER_RE.test(clause) || PAST_HISTORY_CITY_RE.test(clause) || isAmbiguousCityContext(clause)) {
      for (const city of matchedInClause) {
        const kind = /(?:出差|外派|常驻外)/u.test(clause)
          ? 'travel_or_ambiguous_city'
          : (NEGATION_OR_QUALIFIER_RE.test(clause) ? 'negated_city' : 'ambiguous_city')
        reviewNotes.push({
          kind,
          city,
          clause,
        })
      }
      continue
    }

    // Clauses with no negation/past/travel/orgUnit qualifiers express positive city intent
    // (e.g. "上海 / 北京 / 远程的...", "上海技术美术，方向是...", "找上海或杭州的...").
    for (const city of matchedInClause) {
      if (city === '远程') remoteAllowed = true
      else if (!positiveCities.includes(city)) positiveCities.push(city)
    }
  }

  return { cities: positiveCities, remoteAllowed, reviewNotes }
}

function resolveKnownCityOrRemote(seg) {
  const clean = String(seg || '').trim().replace(/市$/u, '')
  if (!clean) return ''
  const id = resolveCityTokenToId(clean)
  if (id === 'remote') return '远程'
  const low = clean.toLowerCase()
  const group = CITY_ALIAS_GROUPS.find(g => g.includes(low))
  return group ? group[0] : ''
}

export function migrateLegacyGoalToIntent({
  goal = '',
  searchTerms = [],
  targetCities = [],
  jobCategories = [],
} = {}) {
  const cleanGoal = String(goal || '').trim().slice(0, 2000)
  const explicitCities = normalizeCitySet(targetCities)
  const parsed = analyzeGoalClauses(cleanGoal)

  let remotePolicy = 'unset'
  const includeCities = []
  const pushInclude = city => {
    if (city === '远程') {
      remotePolicy = 'allowed'
      return
    }
    if (!includeCities.includes(city)) includeCities.push(city)
  }
  for (const c of parsed.cities) pushInclude(c)
  for (const c of explicitCities) pushInclude(c)
  if (parsed.remoteAllowed) remotePolicy = 'allowed'

  const cleanRoleSummary = parsed.reviewNotes.length === 0
    ? stripCityTokensFromRoleGoal(cleanGoal, { allowEmpty: true })
    : cleanGoal

  return {
    version: 1,
    roleSummary: cleanRoleSummary,
    jobCategories: normalizeJobCategories(jobCategories),
    searchTerms: normalizeSearchTerms(searchTerms),
    includeCities,
    excludeCities: [],
    remotePolicy,
    workModes: remotePolicy === 'allowed' ? ['remote'] : [],
    targetSeniority: null,
    migrationPendingReview: parsed.reviewNotes.length > 0,
    migrationNotes: parsed.reviewNotes,
  }
}

export function normalizeSearchIntent(raw, fallbackConfig = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return migrateLegacyGoalToIntent(fallbackConfig)
  }
  const base = emptySearchIntent()
  const remotePolicy = ['unset', 'allowed', 'only', 'excluded'].includes(raw.remotePolicy)
    ? raw.remotePolicy
    : 'unset'
  const includeCities = normalizeCitySet(raw.includeCities).filter(c => c !== '远程')
  const excludeCities = normalizeCitySet(raw.excludeCities).filter(c => c !== '远程')
  const migrationPendingReview = Boolean(raw.migrationPendingReview)
  let roleSummary = typeof raw.roleSummary === 'string' ? raw.roleSummary.trim().slice(0, 2000) : ''
  if (!migrationPendingReview && roleSummary && (includeCities.length > 0 || remotePolicy === 'allowed' || remotePolicy === 'only')) {
    const parsedRole = analyzeGoalClauses(roleSummary)
    const includeSet = new Set(includeCities.map(c => c.toLowerCase()))
    const remoteSynced = !parsedRole.remoteAllowed || remotePolicy === 'allowed' || remotePolicy === 'only'
    const allMentionedCitiesSynced = parsedRole.cities.every(c => includeSet.has(c.toLowerCase())) && remoteSynced
    const hasMatchedToken = parsedRole.cities.length > 0 || (parsedRole.remoteAllowed && (remotePolicy === 'allowed' || remotePolicy === 'only'))
    if (
      parsedRole.reviewNotes.length === 0
      && hasMatchedToken
      && allMentionedCitiesSynced
    ) {
      roleSummary = stripCityTokensFromRoleGoal(roleSummary, { allowEmpty: true })
    }
  }
  return {
    ...base,
    roleSummary,
    jobCategories: normalizeJobCategories(raw.jobCategories ?? fallbackConfig.jobCategories),
    searchTerms: normalizeSearchTerms(raw.searchTerms),
    includeCities,
    excludeCities,
    remotePolicy,
    workModes: Array.isArray(raw.workModes)
      ? [...new Set(raw.workModes.map(m => String(m || '').trim().toLowerCase()).filter(m => ['onsite', 'hybrid', 'remote'].includes(m)))]
      : (remotePolicy === 'allowed' || remotePolicy === 'only' ? ['remote'] : []),
    targetSeniority: typeof raw.targetSeniority === 'string' && raw.targetSeniority.trim()
      ? raw.targetSeniority.trim().slice(0, 40)
      : null,
    migrationPendingReview,
    migrationNotes: Array.isArray(raw.migrationNotes)
      ? raw.migrationNotes.filter(n => n && typeof n === 'object').slice(0, 12)
      : [],
  }
}

export function applyIntentPatch(currentIntent, patch = {}) {
  const next = normalizeSearchIntent(currentIntent)
  if (!patch || typeof patch !== 'object') return next

  const hasExplicitIntentPatch = Boolean(patch.intent && typeof patch.intent === 'object' && !Array.isArray(patch.intent))
  const hasExplicitIntentCities = hasExplicitIntentPatch && 'includeCities' in patch.intent
  const hasExplicitIntentRemote = hasExplicitIntentPatch && 'remotePolicy' in patch.intent
    && ['unset', 'allowed', 'only', 'excluded'].includes(patch.intent.remotePolicy)

  if (hasExplicitIntentPatch) {
    const p = patch.intent
    if ('jobCategories' in p) next.jobCategories = normalizeJobCategories(p.jobCategories, { strict: true })
    if ('roleSummary' in p) next.roleSummary = String(p.roleSummary || '').trim().slice(0, 2000)
    if ('searchTerms' in p) next.searchTerms = normalizeSearchTerms(p.searchTerms)
    let explicitIncludeHadRemote = false
    if ('includeCities' in p) {
      const normalizedInc = normalizeCitySet(p.includeCities)
      explicitIncludeHadRemote = normalizedInc.includes('远程')
      next.includeCities = normalizedInc.filter(c => c !== '远程')
    }
    if ('excludeCities' in p) next.excludeCities = normalizeCitySet(p.excludeCities).filter(c => c !== '远程')
    if ('remotePolicy' in p && ['unset', 'allowed', 'only', 'excluded'].includes(p.remotePolicy)) {
      next.remotePolicy = p.remotePolicy
    }
    if (explicitIncludeHadRemote && next.remotePolicy === 'unset') {
      next.remotePolicy = 'allowed'
    }
    if ('targetSeniority' in p) {
      next.targetSeniority = typeof p.targetSeniority === 'string' && p.targetSeniority.trim()
        ? p.targetSeniority.trim().slice(0, 40)
        : null
    }
    if (p.dismissMigrationReview === true) {
      next.migrationPendingReview = false
      next.migrationNotes = []
    }
  }

  if ('jobCategories' in patch && !(hasExplicitIntentPatch && 'jobCategories' in patch.intent)) {
    next.jobCategories = normalizeJobCategories(patch.jobCategories, { strict: true })
  }

  if ('goal' in patch) {
    const cleanGoal = String(patch.goal || '').trim().slice(0, 2000)
    next.roleSummary = cleanGoal
    // When user edits goal text without providing explicit structured cities in the same patch,
    // parse only unambiguous positive cities and strip redundant city prefixes from roleSummary.
    if (!('targetCities' in patch) && !patch.intent) {
      const parsed = analyzeGoalClauses(cleanGoal)
      if (parsed.reviewNotes.length === 0) {
        const merged = new Set(next.includeCities.map(c => c.toLowerCase()))
        for (const c of parsed.cities) {
          if (c === '远程') next.remotePolicy = next.remotePolicy === 'only' ? 'only' : 'allowed'
          else if (!merged.has(c.toLowerCase())) {
            next.includeCities.push(c)
            merged.add(c.toLowerCase())
          }
        }
        if (parsed.remoteAllowed && next.remotePolicy === 'unset') next.remotePolicy = 'allowed'
        if (parsed.cities.length > 0 || parsed.remoteAllowed) {
          next.roleSummary = stripCityTokensFromRoleGoal(cleanGoal, { allowEmpty: true })
        }
      } else {
        next.migrationPendingReview = true
        next.migrationNotes = parsed.reviewNotes
      }
    } else if (next.includeCities.length > 0 || next.remotePolicy === 'allowed' || next.remotePolicy === 'only') {
      const parsedGoal = analyzeGoalClauses(cleanGoal)
      const hasSyncedLocToken = parsedGoal.cities.length > 0
        || (parsedGoal.remoteAllowed && (next.remotePolicy === 'allowed' || next.remotePolicy === 'only'))
      if (parsedGoal.reviewNotes.length === 0 && hasSyncedLocToken) {
        next.roleSummary = stripCityTokensFromRoleGoal(cleanGoal, { allowEmpty: true })
      }
    }
  }

  if ('searchTerms' in patch) {
    next.searchTerms = normalizeSearchTerms(patch.searchTerms)
  }

  if ('targetCities' in patch && (!hasExplicitIntentCities || !hasExplicitIntentRemote)) {
    const clean = normalizeTargetCitiesPatch(patch.targetCities)
    if (!hasExplicitIntentCities) next.includeCities = []
    let hasRemote = false
    for (const c of clean) {
      const canon = canonicalCityToken(c)
      if (canon === '远程') hasRemote = true
      else if (!hasExplicitIntentCities && canon && !next.includeCities.some(x => x.toLowerCase() === canon.toLowerCase())) {
        next.includeCities.push(canon)
      }
    }
    if (!hasExplicitIntentRemote) {
      if (hasRemote) next.remotePolicy = next.remotePolicy === 'only' ? 'only' : 'allowed'
      else if (next.remotePolicy === 'allowed') next.remotePolicy = 'unset'
    }
  }

  if (typeof patch.targetCityAdd === 'string' && patch.targetCityAdd.trim()) {
    const canon = canonicalCityToken(patch.targetCityAdd)
    if (canon === '远程') {
      next.remotePolicy = next.remotePolicy === 'only' ? 'only' : 'allowed'
    } else if (canon) {
      if (!next.includeCities.some(c => c.toLowerCase() === canon.toLowerCase())) {
        next.includeCities.push(canon)
      }
      next.excludeCities = next.excludeCities.filter(c => c.toLowerCase() !== canon.toLowerCase())
    }
  }

  if (typeof patch.targetCityRemove === 'string' && patch.targetCityRemove.trim()) {
    const canon = canonicalCityToken(patch.targetCityRemove)
    if (canon === '远程') {
      if (next.remotePolicy === 'allowed' || next.remotePolicy === 'only') next.remotePolicy = 'unset'
    } else if (canon) {
      next.includeCities = next.includeCities.filter(c => c.toLowerCase() !== canon.toLowerCase())
    }
  }

  if (typeof patch.excludeCityAdd === 'string' && patch.excludeCityAdd.trim()) {
    const canon = canonicalCityToken(patch.excludeCityAdd)
    if (canon === '远程') {
      next.remotePolicy = 'excluded'
    } else if (canon) {
      if (!next.excludeCities.some(c => c.toLowerCase() === canon.toLowerCase())) {
        next.excludeCities.push(canon)
      }
      next.includeCities = next.includeCities.filter(c => c.toLowerCase() !== canon.toLowerCase())
    }
  }

  if (typeof patch.excludeCityRemove === 'string' && patch.excludeCityRemove.trim()) {
    const canon = canonicalCityToken(patch.excludeCityRemove)
    if (canon === '远程') {
      if (next.remotePolicy === 'excluded') next.remotePolicy = 'unset'
    } else if (canon) {
      next.excludeCities = next.excludeCities.filter(c => c.toLowerCase() !== canon.toLowerCase())
    }
  }

  if ('targetSeniority' in patch) {
    next.targetSeniority = typeof patch.targetSeniority === 'string' && patch.targetSeniority.trim()
      ? patch.targetSeniority.trim().slice(0, 40)
      : null
  }

  if (patch.dismissMigrationReview === true) {
    next.migrationPendingReview = false
    next.migrationNotes = []
  }

  return next
}

export function intentTargetCitiesForConfig(intent) {
  const norm = normalizeSearchIntent(intent)
  const out = [...norm.includeCities]
  if (norm.remotePolicy === 'allowed' || norm.remotePolicy === 'only') {
    if (!out.some(c => c.toLowerCase() === '远程')) out.push('远程')
  }
  return out
}

export function stripCityTokensFromRoleGoal(goal = '', { allowEmpty = false } = {}) {
  const raw = String(goal || '').trim()
  if (!raw) return ''
  const clauses = raw
    .split(/([,，。；;!\n]+)/u)
    .filter(Boolean)
  const out = []
  for (let i = 0; i < clauses.length; i += 1) {
    const part = clauses[i]
    if (/^[,，。；;!\n]+$/u.test(part)) continue
    if (NEGATION_OR_QUALIFIER_RE.test(part) && ALL_CITY_ALIASES.some(a => containsCityToken(part.toLowerCase(), a))) {
      continue
    }
    let cleaned = part.trim()
    // Strip leading "上海 / 北京 / 远程的 " city prefixes while keeping the actual role phrase intact
    const deIdx = cleaned.indexOf('的')
    if (deIdx > 0 && deIdx <= 40) {
      const head = cleaned.slice(0, deIdx).replace(POSITIVE_STAY_PREFIX_RE, '').trim()
      const headTokens = head.split(TOKEN_SPLIT_RE).map(s => s.trim()).filter(Boolean)
      if (headTokens.length > 0 && headTokens.every(tok => Boolean(resolveKnownCityOrRemote(tok)))) {
        cleaned = cleaned.slice(deIdx + 1).trim()
      }
    }
    // Also strip trailing " · 杭州" or leading space/slash-delimited city lists ("上海 / 北京 / 远程 AI Infra")
    cleaned = cleaned.replace(/\s*[·|]\s*([^\s·|]+)$/u, (m, tail) => (resolveKnownCityOrRemote(tail) ? '' : m)).trim()
    const headParts = cleaned.replace(POSITIVE_STAY_PREFIX_RE, '').trim()
    const words = headParts.split(/\s+/u).filter(Boolean)
    const strippedCityPrefix = words.slice()
    let sawPrefixCity = false
    while (strippedCityPrefix.length > 0) {
      const tok = strippedCityPrefix[0]
      if (/^(?:\/|\||·|、|或|and|or)$/iu.test(tok)) {
        if (!sawPrefixCity) break
        strippedCityPrefix.shift()
        continue
      }
      const subToks = tok.split(/[\/|、]+/u).filter(Boolean)
      const isCompoundRemoteNoun = subToks.length === 1
        && subToks[0].toLowerCase() === 'remote'
        && strippedCityPrefix.length > 1
        && ENGLISH_REMOTE_COMPOUND_NOUN_RE.test(strippedCityPrefix[1])
      if (!isCompoundRemoteNoun && subToks.length > 0 && subToks.every(s => Boolean(resolveKnownCityOrRemote(s)))) {
        sawPrefixCity = true
        strippedCityPrefix.shift()
        continue
      }
      break
    }
    if (sawPrefixCity) {
      cleaned = strippedCityPrefix.join(' ').replace(/^(?:的|岗位|职位)\s*/u, '').trim()
    }
    if (cleaned) out.push(cleaned)
  }
  const joined = out.join('，').slice(0, 600)
  return joined || (allowEmpty ? '' : raw.slice(0, 600))
}

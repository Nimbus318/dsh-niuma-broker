export const CITY_ALIAS_GROUPS = [
  ['上海', 'shanghai'],
  ['北京', 'beijing'],
  ['深圳', 'shenzhen'],
  ['杭州', 'hangzhou'],
  ['广州', 'guangzhou'],
  ['成都', 'chengdu'],
  ['南京', 'nanjing'],
  ['苏州', 'suzhou'],
  ['武汉', 'wuhan'],
  ['西安', 'xian', "xi'an"],
  ['厦门', 'xiamen'],
  ['重庆', 'chongqing'],
  ['珠海', 'zhuhai'],
  ['香港', 'hong kong', '新界', '九龙', '港岛', '香港岛', 'new territories', 'kowloon', 'hong kong island'],
  ['新加坡', 'singapore'],
  ['远程', 'remote', '居家办公'],
]

export const REMOTE_CITY_ALIASES = new Set(['远程', 'remote', '居家办公'])
const ALL_CITY_ALIASES = CITY_ALIAS_GROUPS.flat().sort((a, b) => b.length - a.length)

const NEGATION_OR_QUALIFIER_RE = /(?:不考虑|不要|不去|不想去|暂不|排除|除了|非|避免|别推|不看|出差|常驻外|外派|not\s+|no\s+|except\s+|exclude\s+|avoid\s+)/iu
const POSITIVE_STAY_PREFIX_RE = /^(?:想留|想在|只在|只看|意向|目标|期望|base|based\s+in)\s*/iu

export function containsCityToken(textLower, alias) {
  if (alias === '九龙') return /九龙(?!(?:坡|湖|山|镇|村|关))/u.test(textLower)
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
    legacyGoalText: '',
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
const TOKEN_SPLIT_RE = /[/|、\s和与及]+/u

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

    if (NEGATION_OR_QUALIFIER_RE.test(clause)) {
      for (const city of matchedInClause) {
        reviewNotes.push({
          kind: /(?:出差|外派|常驻外)/u.test(clause) ? 'travel_or_ambiguous_city' : 'negated_city',
          city,
          clause,
        })
      }
      continue
    }

    // Also inspect structural leading location prefix (e.g. "上海 / 北京 / 远程的 AI Infra...")
    const stripped = clause.replace(POSITIVE_STAY_PREFIX_RE, '')
    const headSegment = stripped.includes('的') ? stripped.slice(0, stripped.indexOf('的')).trim() : stripped
    const segments = headSegment.split(TOKEN_SPLIT_RE).map(s => s.trim()).filter(Boolean)
    const leadingPositive = segments.length > 0 && segments.every(seg => Boolean(resolveKnownCityOrRemote(seg)))

    if (leadingPositive || clauses.length === 1) {
      for (const city of matchedInClause) {
        if (city === '远程') remoteAllowed = true
        else if (!positiveCities.includes(city)) positiveCities.push(city)
      }
    } else {
      for (const city of matchedInClause) {
        if (POSITIVE_STAY_PREFIX_RE.test(clause)) {
          if (city === '远程') remoteAllowed = true
          else if (!positiveCities.includes(city)) positiveCities.push(city)
        } else {
          reviewNotes.push({ kind: 'ambiguous_city', city, clause })
        }
      }
    }
  }

  return { cities: positiveCities, remoteAllowed, reviewNotes }
}

function resolveKnownCityOrRemote(seg) {
  const low = String(seg || '').trim().replace(/市$/u, '').toLowerCase()
  if (!low) return ''
  const group = CITY_ALIAS_GROUPS.find(g => g.includes(low))
  return group ? group[0] : ''
}

export function migrateLegacyGoalToIntent({
  goal = '',
  searchTerms = [],
  targetCities = [],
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

  return {
    version: 1,
    roleSummary: cleanGoal,
    legacyGoalText: cleanGoal,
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
  return {
    ...base,
    roleSummary: typeof raw.roleSummary === 'string' ? raw.roleSummary.trim().slice(0, 2000) : '',
    legacyGoalText: typeof raw.legacyGoalText === 'string' ? raw.legacyGoalText.trim().slice(0, 2000) : '',
    searchTerms: normalizeSearchTerms(raw.searchTerms),
    includeCities: normalizeCitySet(raw.includeCities).filter(c => c !== '远程'),
    excludeCities: normalizeCitySet(raw.excludeCities).filter(c => c !== '远程'),
    remotePolicy,
    workModes: Array.isArray(raw.workModes)
      ? [...new Set(raw.workModes.map(m => String(m || '').trim().toLowerCase()).filter(m => ['onsite', 'hybrid', 'remote'].includes(m)))]
      : (remotePolicy === 'allowed' || remotePolicy === 'only' ? ['remote'] : []),
    targetSeniority: typeof raw.targetSeniority === 'string' && raw.targetSeniority.trim()
      ? raw.targetSeniority.trim().slice(0, 40)
      : null,
    migrationPendingReview: Boolean(raw.migrationPendingReview),
    migrationNotes: Array.isArray(raw.migrationNotes)
      ? raw.migrationNotes.filter(n => n && typeof n === 'object').slice(0, 12)
      : [],
  }
}

export function applyIntentPatch(currentIntent, patch = {}) {
  const next = normalizeSearchIntent(currentIntent)
  if (!patch || typeof patch !== 'object') return next

  if (patch.intent && typeof patch.intent === 'object' && !Array.isArray(patch.intent)) {
    const p = patch.intent
    if ('roleSummary' in p) next.roleSummary = String(p.roleSummary || '').trim().slice(0, 2000)
    if ('searchTerms' in p) next.searchTerms = normalizeSearchTerms(p.searchTerms)
    if ('includeCities' in p) next.includeCities = normalizeCitySet(p.includeCities).filter(c => c !== '远程')
    if ('excludeCities' in p) next.excludeCities = normalizeCitySet(p.excludeCities).filter(c => c !== '远程')
    if ('remotePolicy' in p && ['unset', 'allowed', 'only', 'excluded'].includes(p.remotePolicy)) {
      next.remotePolicy = p.remotePolicy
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

  if ('goal' in patch) {
    const cleanGoal = String(patch.goal || '').trim().slice(0, 2000)
    next.roleSummary = cleanGoal
    // When user edits goal text without providing explicit structured cities in the same patch,
    // parse only unambiguous positive cities if no explicit includeCities override was given.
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
      } else {
        next.migrationPendingReview = true
        next.migrationNotes = parsed.reviewNotes
      }
    }
  }

  if ('searchTerms' in patch) {
    next.searchTerms = normalizeSearchTerms(patch.searchTerms)
  }

  if ('targetCities' in patch) {
    const clean = normalizeTargetCitiesPatch(patch.targetCities)
    next.includeCities = []
    let hasRemote = false
    for (const c of clean) {
      const canon = canonicalCityToken(c)
      if (canon === '远程') hasRemote = true
      else if (canon && !next.includeCities.some(x => x.toLowerCase() === canon.toLowerCase())) {
        next.includeCities.push(canon)
      }
    }
    if (hasRemote) next.remotePolicy = next.remotePolicy === 'only' ? 'only' : 'allowed'
    else if (next.remotePolicy === 'allowed') next.remotePolicy = 'unset'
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

export const SPOTLIGHT_BATCH_SIZE = 6
export const SPOTLIGHT_MAX_PER_COMPANY = 2
export const SPOTLIGHT_DEMOTE_THRESHOLD = 3
export const SAVED_STAGE_SET = new Set(['discovered', 'opened', 'prepared'])
const SPOTLIGHT_ELIGIBLE_TIERS = new Set(['top', 'good', 'stretch'])
const EXPOSURE_RETENTION_DAYS = 60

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

const REMOTE_CITY_ALIASES = new Set(['远程', 'remote', '居家办公'])
const ALL_CITY_ALIASES = CITY_ALIAS_GROUPS.flat().sort((a, b) => b.length - a.length)

export function containsCityToken(textLower, alias) {
  if (alias === '九龙') return /九龙(?!(?:坡|湖|山|镇|村|关))/u.test(textLower)
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  if (/^[a-z]/iu.test(alias)) {
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'iu').test(textLower)
  }
  return textLower.includes(alias)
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
    const low = clean.toLowerCase()
    const group = CITY_ALIAS_GROUPS.find(g => g.includes(low))
    const key = group ? group[0] : low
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

export function applyTargetCitiesConfigPatch(baseCities = [], patch = {}, nextCities = null) {
  let out = Array.isArray(nextCities) ? nextCities : (Array.isArray(baseCities) ? baseCities : [])
  if (typeof patch?.targetCityAdd === 'string') out = addCityToList(out, patch.targetCityAdd)
  if (typeof patch?.targetCityRemove === 'string') out = removeCityFromList(out, patch.targetCityRemove)
  return normalizeTargetCitiesPatch(out)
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

export function appendCityToGoal(goal = '', cityToken = '') {
  const cleanCity = String(cityToken || '').trim().replace(/市$/u, '')
  const cleanGoal = String(goal || '').trim()
  if (!cleanCity) return cleanGoal
  if (!cleanGoal) return cleanCity
  const lowCity = cleanCity.toLowerCase()
  const aliases = CITY_ALIAS_GROUPS.find(g => g.includes(lowCity)) || [lowCity]
  const lowGoal = cleanGoal.toLowerCase()
  if (aliases.some(alias => containsCityToken(lowGoal, alias))) return cleanGoal

  const tokenPattern = ALL_CITY_ALIASES
    .map(a => {
      if (a === '九龙') return '九龙(?!(?:坡|湖|山|镇|村|关))'
      const esc = a.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
      return /^[a-z]/iu.test(a) ? `(?<![a-z0-9])${esc}(?![a-z0-9])` : esc
    })
    .join('|')
  const matchAll = [...cleanGoal.matchAll(new RegExp(tokenPattern, 'giu'))]
  if (matchAll.length > 0) {
    const runs = []
    for (const m of matchAll) {
      const tok = m[0]
      const start = m.index ?? 0
      const end = start + tok.length
      const prev = runs[runs.length - 1]
      const gap = prev ? cleanGoal.slice(prev.end, start) : ''
      if (prev && /^\s*[/、,，·|]\s*$/u.test(gap)) {
        prev.items.push({ tok, start, end, sepFromPrev: gap })
        prev.end = end
      } else {
        runs.push({ start, end, items: [{ tok, start, end, sepFromPrev: '' }] })
      }
    }
    const targetRun = runs.find(r => r.items.length >= 2) || runs[0]
    if (targetRun && !REMOTE_CITY_ALIASES.has(lowCity)) {
      const lastItem = targetRun.items[targetRun.items.length - 1]
      const isLastRemote = REMOTE_CITY_ALIASES.has(lastItem.tok.toLowerCase())
      const preferredSep = targetRun.items.find(it => it.sepFromPrev)?.sepFromPrev
        || (/[\u4e00-\u9fff]/u.test(cleanGoal) ? ' / ' : ', ')
      if (isLastRemote && targetRun.items.length >= 2) {
        const beforePos = lastItem.start
        return `${cleanGoal.slice(0, beforePos)}${cleanCity}${lastItem.sepFromPrev}${cleanGoal.slice(beforePos)}`
      }
      if (!isLastRemote) {
        return `${cleanGoal.slice(0, lastItem.end)}${preferredSep}${cleanCity}${cleanGoal.slice(lastItem.end)}`
      }
    }
  }

  const sep = /[\u4e00-\u9fff]/u.test(`${cleanGoal}${cleanCity}`) ? ' · ' : ', '
  return `${cleanGoal}${sep}${cleanCity}`
}

export function localDayKey(date = new Date(), timeZone = '') {
  const d = date instanceof Date ? date : new Date(date)
  if (!Number.isFinite(d.getTime())) return ''
  const tz = String(timeZone || '').trim()
  if (tz) {
    try {
      const formatted = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(d)
      if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) return formatted
    } catch {}
  }
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function normalizeCompanyKey(item) {
  return String(item?.company || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

export function normalizeRoleDedupKey(item) {
  const company = normalizeCompanyKey(item)
  const title = String(item?.title || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
  const location = String(item?.location || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
  return `${company}::${title}::${location}`
}

export function isSpotlightEligibleJob(item) {
  if (!item || item.closedAt) return false
  const stage = item.stage ?? item.status ?? 'discovered'
  if (!SAVED_STAGE_SET.has(stage)) return false
  const fb = item.feedback?.status
  if (fb === 'dismissed' || fb === 'pinned') return false
  if (item.match?.zone !== 'rubric_v2') return false
  return SPOTLIGHT_ELIGIBLE_TIERS.has(item.match?.tier)
}

export function exposureBucketOf(jobId, exposureMap = {}) {
  const count = Math.max(0, Number(exposureMap?.[jobId]?.count) || 0)
  if (count === 0) return 0
  if (count < SPOTLIGHT_DEMOTE_THRESHOLD) return 1
  return 2
}

/**
 * Selects up to `batchSize` diverse evaluated `rubric_v2` roles for the 「今日精选」 deck.
 * Server-supplied order is preserved within each exposure bucket (`0 < 1..2 < >=3`),
 * while preferring confirmed (`!uncertain`) matches, capping per company, and deduping `(company, title)`.
 */
export function selectSpotlightBatch(
  orderedOpportunities = [],
  exposureMap = {},
  { excludeIds = new Set(), batchSize = SPOTLIGHT_BATCH_SIZE, maxPerCompany = SPOTLIGHT_MAX_PER_COMPANY } = {},
) {
  const eligible = []
  let unseenCount = 0
  let warmCount = 0
  let demotedCount = 0

  for (let idx = 0; idx < orderedOpportunities.length; idx += 1) {
    const item = orderedOpportunities[idx]
    if (!isSpotlightEligibleJob(item)) continue
    const bucket = exposureBucketOf(item.id, exposureMap)
    if (bucket === 0) unseenCount += 1
    else if (bucket === 1) warmCount += 1
    else demotedCount += 1
    if (bucket >= 2) continue
    eligible.push({
      item,
      idx,
      bucket,
      uncertainRank: item.match?.uncertain === true ? 1 : 0,
    })
  }

  eligible.sort((a, b) =>
    (a.bucket - b.bucket)
    || (a.uncertainRank - b.uncertainRank)
    || (a.idx - b.idx),
  )

  const picked = []
  const pickedIds = new Set()
  const companyCounts = new Map()
  const seenRoleKeys = new Set()
  const excludedSet = excludeIds instanceof Set ? excludeIds : new Set(excludeIds || [])

  const tryFill = ({ respectExclude = true, respectCompanyCap = true, respectRoleDedup = true } = {}) => {
    for (const row of eligible) {
      if (picked.length >= batchSize) break
      const { item } = row
      if (pickedIds.has(item.id)) continue
      if (respectExclude && excludedSet.has(item.id)) continue
      const coKey = normalizeCompanyKey(item) || item.id
      if (respectCompanyCap && (companyCounts.get(coKey) || 0) >= maxPerCompany) continue
      const roleKey = normalizeRoleDedupKey(item)
      if (respectRoleDedup && roleKey !== '::::' && seenRoleKeys.has(roleKey)) continue

      picked.push(item)
      pickedIds.add(item.id)
      companyCounts.set(coKey, (companyCounts.get(coKey) || 0) + 1)
      seenRoleKeys.add(roleKey)
    }
  }

  // Pass 1: fresh vs previous batch, diverse companies, unique (company, title)
  tryFill({ respectExclude: true, respectCompanyCap: true, respectRoleDedup: true })
  // Pass 2: if same company fills the remaining unviewed pool, relax company cap before repeating previous batch
  if (picked.length < batchSize) {
    tryFill({ respectExclude: true, respectCompanyCap: false, respectRoleDedup: true })
  }

  return {
    items: picked,
    unseenCount,
    warmCount,
    demotedCount,
    totalEligibleCount: eligible.length,
  }
}

/**
 * Increments skip exposure by +1 at most once per calendar day for unacted cards
 * when the user explicitly clicks 「换一批」.
 */
export function recordBatchSkipExposure(exposureMap = {}, unactedJobIds = [], today = localDayKey()) {
  const next = {}
  const cutoffMs = today ? Date.parse(today) - EXPOSURE_RETENTION_DAYS * 86_400_000 : NaN
  const rawEntries = Object.entries(exposureMap && typeof exposureMap === 'object' ? exposureMap : {})
  const pruneOld = rawEntries.length > 1000 && Number.isFinite(cutoffMs)

  for (const [id, entry] of rawEntries) {
    if (!id || !entry || typeof entry !== 'object') continue
    const count = Math.max(0, Number(entry.count) || 0)
    const lastDay = typeof entry.lastDay === 'string' ? entry.lastDay : ''
    if (count === 0) continue
    if (pruneOld && lastDay) {
      const ts = Date.parse(lastDay)
      if (Number.isFinite(ts) && ts < cutoffMs) continue
    }
    next[id] = { count, lastDay }
  }

  if (!today) return next
  for (const rawId of (Array.isArray(unactedJobIds) ? unactedJobIds : [])) {
    const id = String(rawId || '').trim()
    if (!id) continue
    const prev = next[id] || { count: 0, lastDay: '' }
    if (prev.lastDay === today) {
      next[id] = prev
      continue
    }
    next[id] = { count: prev.count + 1, lastDay: today }
  }
  return next
}

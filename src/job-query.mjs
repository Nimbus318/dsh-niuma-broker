import { createHash } from 'node:crypto'
import { PLACE_RULE_BY_ID, normalizeJobLocation, resolveCityTokenToId } from './location-normalize.mjs'
import { applyIntentPatch, emptySearchIntent, normalizeSearchIntent } from './search-intent.mjs'
import { RESUME_SNAPSHOT_MAX_CHARS, segmentTextForRubric } from './triage-rubric.mjs'

const ROLE_STOPWORDS = new Set([
  '的', '和', '与', '及', '或', '在', '找', '想', '看', '做', '偏', '向', '类',
  '工程师', '资深', '高级', '专家', '架构师', '负责人', '研发', '开发', '岗位',
  'engineer', 'senior', 'staff', 'principal', 'lead', 'architect', 'developer', 'role', 'roles',
  'ic', 'remote', '远程', '居家办公', '全国', '不限',
])

const ROLE_NEGATION_SEGMENT_RE = /(?:不考虑|不要|不去|不想去|暂不|排除|除了|避免|别推|不看|出差|外派|not\s+|no\s+|except\s+|exclude\s+|avoid\s+)/iu

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function matchesRoleTerm(haystack, rawTerm) {
  const clean = String(rawTerm || '').trim()
  if (!clean) return false
  const low = clean.toLowerCase()
  if (/^[a-z0-9._+-]{1,40}$/iu.test(low) && low.length <= 5) {
    return new RegExp(`(?<![a-z0-9])${escapeRegex(low)}(?![a-z0-9])`, 'iu').test(haystack)
  }
  return haystack.includes(low)
}

function extractFallbackRoleTerms(roleSummary = '') {
  const clean = String(roleSummary || '').trim()
  if (!clean) return []
  const positiveClauses = clean
    .split(/[,，。；;!\n]+/u)
    .filter(c => c.trim() && !ROLE_NEGATION_SEGMENT_RE.test(c))
  const out = []
  const seen = new Set()
  for (const clause of positiveClauses) {
    const tokens = clause
      .split(/[\s/、|·()（）【】[\]：:]+/u)
      .map(t => t.trim())
      .filter(Boolean)
    for (const tok of tokens) {
      const stripTail = tok.replace(/(?:的|工程师|资深|高级|专家|架构师|负责人|研发|开发)$/u, '').trim()
      const candidates = stripTail && stripTail !== tok ? [tok, stripTail] : [tok]
      for (const c of candidates) {
        const low = c.toLowerCase()
        if (low.length < 2 || ROLE_STOPWORDS.has(low)) continue
        if (resolveCityTokenToId(c) && !/^(?:ai|go|ml|ui)$/iu.test(low)) {
          // Skip pure place names unless it happens to be an explicit skill acronym
          if (PLACE_RULE_BY_ID.has(resolveCityTokenToId(c))) continue
        }
        if (seen.has(low)) continue
        seen.add(low)
        out.push(c)
      }
    }
  }
  return out.slice(0, 12)
}

/**
 * Pure role/direction classification — 100% invariant to city/location constraints.
 */
export function classifyRoleFit(job, { searchTerms = [], roleSummary = '', hasRoleGoal = false } = {}) {
  if (!hasRoleGoal) return { status: 'unset', matchedTerms: [] }
  const rubric = job?.match?.rubric
  if (job?.match?.zone === 'rubric_v2' && rubric && rubric.incomplete !== true) {
    const d = Number(rubric.D ?? 0)
    return { status: d >= 2 ? 'verified' : 'rejected', matchedTerms: [] }
  }
  if (job?.match?.zone === 'legacy_v1' || job?.match?.mode === 'llm' || (!job?.match?.zone && job?.match?.tier && job?.match?.rubric?.incomplete !== true)) {
    const tier = job.match.tier
    if (tier === 'top' || tier === 'good') return { status: 'verified', matchedTerms: [] }
    if (tier === 'skip') return { status: 'rejected', matchedTerms: [] }
  }

  // Never consider job.location / job.orgUnit; match only confirmed searchTerms or clean role words in title/JD.
  const explicitTerms = (Array.isArray(searchTerms) ? searchTerms : [])
    .map(t => String(t || '').trim())
    .filter(Boolean)
  const terms = explicitTerms.length > 0 ? explicitTerms : extractFallbackRoleTerms(roleSummary)
  if (terms.length === 0) return { status: 'unreviewed', matchedTerms: [] }

  const titleAndJd = `${String(job?.title || '')}\n${String(job?.jd || '').slice(0, 1600)}`.toLowerCase()
  const matchedTerms = terms.filter(t => matchesRoleTerm(titleAndJd, t))
  if (matchedTerms.length > 0) {
    return { status: 'candidate', matchedTerms }
  }
  return { status: 'unreviewed', matchedTerms: [] }
}

/**
 * Evaluates explicit job location options against structured SearchIntent.
 * Pure function of normalized location/workMode & intent constraints.
 */
export function classifyLocationFit(job, { intent, locale = 'zh', normalizedLocation = null } = {}) {
  const norm = normalizedLocation || normalizeJobLocation(job, locale)
  const normIntent = intent && typeof intent === 'object' ? intent : emptySearchIntent()
  const includeIds = new Set(
    (Array.isArray(normIntent.includeCities) ? normIntent.includeCities : [])
      .map(resolveCityTokenToId)
      .filter(id => id && id !== 'remote'),
  )
  const excludeIds = new Set(
    (Array.isArray(normIntent.excludeCities) ? normIntent.excludeCities : [])
      .map(resolveCityTokenToId)
      .filter(id => id && id !== 'remote'),
  )
  const remotePolicy = ['unset', 'allowed', 'only', 'excluded'].includes(normIntent.remotePolicy)
    ? normIntent.remotePolicy
    : 'unset'

  // Filter out explicitly excluded options cleanly (preserving other options on multi-city postings).
  const remainingOptions = norm.options.filter(opt => {
    if (opt.cityId && excludeIds.has(opt.cityId)) return false
    if (remotePolicy === 'excluded' && opt.workMode === 'remote') return false
    return true
  })

  if (norm.options.length > 0 && remainingOptions.length === 0) {
    return { status: 'excluded', matchedCityIds: [], norm }
  }
  if (norm.cityIds.size > 0 && [...norm.cityIds].every(id => excludeIds.has(id))) {
    return { status: 'excluded', matchedCityIds: [], norm }
  }
  if (remotePolicy === 'excluded' && norm.locationKind === 'remote_only') {
    return { status: 'excluded', matchedCityIds: [], norm }
  }

  if (remotePolicy === 'only') {
    const remoteMatched = remainingOptions.some(opt => (
      opt.workMode === 'remote' && (includeIds.size === 0 || !opt.cityId || includeIds.has(opt.cityId))
    )) || (norm.isRemote && norm.locationKind === 'remote_only')
    if (remoteMatched) {
      const matchedCityIds = remainingOptions
        .filter(o => o.cityId && (includeIds.size === 0 || includeIds.has(o.cityId)))
        .map(o => o.cityId)
      return { status: 'matched', matchedCityIds: [...new Set(matchedCityIds)], norm }
    }
    if (norm.locationKind === 'nationwide') return { status: 'nationwide', matchedCityIds: [], norm }
    if (norm.locationKind === 'unspecified') return { status: 'unspecified', matchedCityIds: [], norm }
    return { status: 'off_target', matchedCityIds: [], norm }
  }

  // No explicit city inclusion list (e.g. unset, remote allowed, or only excludeCities / remotePolicy=excluded):
  // every remaining non-excluded on-site, nationwide, unspecified, or non-excluded remote posting stays eligible.
  if (includeIds.size === 0) {
    const matchedCityIds = [...new Set(remainingOptions.map(o => o.cityId).filter(Boolean))]
    return { status: 'matched', matchedCityIds, norm }
  }

  const matchedCityIds = []
  for (const opt of remainingOptions) {
    if (opt.cityId && includeIds.has(opt.cityId) && !matchedCityIds.includes(opt.cityId)) {
      matchedCityIds.push(opt.cityId)
    }
  }
  if (matchedCityIds.length > 0) {
    return { status: 'matched', matchedCityIds, norm }
  }
  if (remotePolicy === 'allowed' && (remainingOptions.some(opt => opt.workMode === 'remote') || (norm.isRemote && norm.locationKind === 'remote_only'))) {
    return { status: 'matched', matchedCityIds: [], norm }
  }
  if (norm.locationKind === 'nationwide') return { status: 'nationwide', matchedCityIds: [], norm }
  if (norm.locationKind === 'unspecified') return { status: 'unspecified', matchedCityIds: [], norm }
  return { status: 'off_target', matchedCityIds: [], norm }
}

export function isJobReadyForResume(job, { resumeHash = '', basisResumeId = '', hasResume = false } = {}) {
  if (!hasResume || !job) return false
  const rubric = job?.match?.rubric
  if (!rubric || job?.match?.zone !== 'rubric_v2' || rubric.incomplete === true) return false
  if (Number(rubric.D ?? 0) < 2) return false
  const E = rubric.E
  const L = rubric.L
  if (E !== 2 && E !== 3) return false
  if (L !== null && L !== 2 && L !== 3) return false
  const tier = job.match?.tier
  if (tier !== 'top' && tier !== 'good') return false
  if (resumeHash && rubric.snapshotHash && rubric.snapshotHash !== resumeHash) return false
  if (basisResumeId && rubric.resumeId && rubric.resumeId !== basisResumeId) return false
  return true
}

/**
 * Single authoritative job query across Jobs, Insights, Patrol previews, and DSH tools:
 * U (active deduplicated open jobs) -> V (verified role fit) & C (local keyword candidates) -> T = (V ∪ C) ∩ locationFit.
 */
export function queryJobs(opportunities = [], {
  intent = null,
  goal = '',
  searchTerms = [],
  targetCities = [],
  resumeText = '',
  basisResume = null,
  locale = 'zh',
  includeNationwideInTarget = false,
  includeUnspecifiedInTarget = false,
} = {}) {
  const isEn = locale === 'en'
  const normIntent = normalizeSearchIntent(intent, { goal, searchTerms, targetCities })
  const effectiveTerms = normIntent.searchTerms.length > 0
    ? normIntent.searchTerms
    : (Array.isArray(searchTerms) ? searchTerms.map(t => String(t || '').trim()).filter(Boolean) : [])
  const effectiveRoleSummary = normIntent.roleSummary || String(goal || '').trim()
  const hasRoleGoal = Boolean(
    effectiveTerms.length > 0
    || extractFallbackRoleTerms(effectiveRoleSummary).length > 0
    || effectiveRoleSummary,
  )
  const hasLocationFilter = normIntent.includeCities.length > 0
    || normIntent.excludeCities.length > 0
    || normIntent.remotePolicy !== 'unset'

  const cleanResume = String(resumeText || '').trim()
  const hasResume = cleanResume.length >= 40
  const resumeHash = hasResume
    ? createHash('sha256')
      .update(segmentTextForRubric(cleanResume.slice(0, RESUME_SNAPSHOT_MAX_CHARS), 'R').numberedText)
      .digest('hex')
      .slice(0, 12)
    : ''
  const basisResumeId = basisResume?.id || ''

  const seenIds = new Set()
  const allOpenJobs = []
  for (const job of Array.isArray(opportunities) ? opportunities : []) {
    if (!job?.id || job.closedAt || job.feedback?.status === 'dismissed' || seenIds.has(job.id)) continue
    seenIds.add(job.id)
    allOpenJobs.push(job)
  }

  const annotations = new Map()
  const targetJobs = []
  const targetIds = []
  const targetSet = new Set()
  const verifiedIds = []
  const candidateIds = []
  const readyIds = []
  const nationwideIds = []
  const unspecifiedIds = []
  const roleFitJobs = []
  const cityBuckets = new Map()

  const ensureCityBucket = (id, label, addToken, isTarget) => {
    let bucket = cityBuckets.get(id)
    if (!bucket) {
      bucket = {
        id,
        label,
        addToken,
        isTarget,
        fitIds: [],
        verifiedIds: [],
        candidateIds: [],
        totalIds: [],
        allOpenCount: 0,
      }
      cityBuckets.set(id, bucket)
    }
    return bucket
  }

  const targetIncludeIds = new Set(normIntent.includeCities.map(resolveCityTokenToId).filter(Boolean))
  const targetExcludeIds = new Set(normIntent.excludeCities.map(resolveCityTokenToId).filter(Boolean))

  for (const job of allOpenJobs) {
    const normLoc = normalizeJobLocation(job, locale)
    const roleFit = classifyRoleFit(job, {
      searchTerms: effectiveTerms,
      roleSummary: effectiveRoleSummary,
      hasRoleGoal,
    })
    const locationFit = classifyLocationFit(job, {
      intent: normIntent,
      locale,
      normalizedLocation: normLoc,
    })
    const isRoleMatch = roleFit.status === 'verified' || roleFit.status === 'candidate' || roleFit.status === 'unset'
    const isLocMatch = locationFit.status === 'matched'
      || (includeNationwideInTarget && locationFit.status === 'nationwide')
      || (includeUnspecifiedInTarget && locationFit.status === 'unspecified')
    const inTarget = isRoleMatch && isLocMatch
    const isReady = inTarget && isJobReadyForResume(job, { resumeHash, basisResumeId, hasResume })

    annotations.set(job.id, { roleFit, locationFit, normLoc, inTarget, isReady })

    if (isRoleMatch) {
      roleFitJobs.push(job)
      if (locationFit.status === 'nationwide') nationwideIds.push(job.id)
      else if (locationFit.status === 'unspecified') unspecifiedIds.push(job.id)

      for (const city of normLoc.cities) {
        const isTargetCity = !targetExcludeIds.has(city.id) && (
          targetIncludeIds.size > 0
            ? targetIncludeIds.has(city.id)
            : normIntent.remotePolicy !== 'only'
        )
        const b = ensureCityBucket(city.id, city.label, city.addToken, isTargetCity)
        b.totalIds.push(job.id)
        b.fitIds.push(job.id)
        if (roleFit.status === 'verified') b.verifiedIds.push(job.id)
        else if (roleFit.status === 'candidate') b.candidateIds.push(job.id)
      }
      if (normLoc.locationKind === 'remote_only') {
        const b = ensureCityBucket(
          'remote',
          isEn ? 'Remote' : '远程',
          isEn ? 'Remote' : '远程',
          normIntent.remotePolicy === 'excluded'
            ? false
            : (targetIncludeIds.size === 0 || normIntent.remotePolicy === 'allowed' || normIntent.remotePolicy === 'only'),
        )
        b.totalIds.push(job.id)
        b.fitIds.push(job.id)
        if (roleFit.status === 'verified') b.verifiedIds.push(job.id)
        else if (roleFit.status === 'candidate') b.candidateIds.push(job.id)
      }
    }

    if (inTarget) {
      targetJobs.push(job)
      targetIds.push(job.id)
      targetSet.add(job.id)
      if (roleFit.status === 'verified') verifiedIds.push(job.id)
      else if (roleFit.status === 'candidate') candidateIds.push(job.id)
      if (isReady) readyIds.push(job.id)
    }
  }

  // Compute exact monotonic expansion T(intent + city) \ T(intent) per discovered off-target city.
  // An expansion must never shrink T(intent) and is only offered when marginalAddIds.length > 0.
  const cityBreakdown = []
  for (const bucket of cityBuckets.values()) {
    const marginalAddIds = []
    let canExpand = false
    let expandPatch = null
    if (hasLocationFilter && !bucket.isTarget && bucket.addToken) {
      expandPatch = targetIncludeIds.size === 0 && targetExcludeIds.has(bucket.id)
        ? { excludeCityRemove: bucket.addToken }
        : normIntent.remotePolicy === 'only'
          ? { targetCityAdd: bucket.addToken, intent: { remotePolicy: 'allowed' } }
          : { targetCityAdd: bucket.addToken }
      const expandedIntent = applyIntentPatch(normIntent, expandPatch)
      let dropsExisting = false
      for (const job of roleFitJobs) {
        const meta = annotations.get(job.id)
        const locAfter = classifyLocationFit(job, {
          intent: expandedIntent,
          locale,
          normalizedLocation: meta.normLoc,
        })
        if (targetSet.has(job.id)) {
          if (locAfter.status !== 'matched') {
            dropsExisting = true
            break
          }
        } else if (locAfter.status === 'matched') {
          marginalAddIds.push(job.id)
        }
      }
      if (dropsExisting) marginalAddIds.length = 0
      canExpand = !dropsExisting && marginalAddIds.length > 0
    }
    cityBreakdown.push({
      id: bucket.id,
      label: bucket.label,
      addToken: canExpand ? bucket.addToken : '',
      expandPatch: canExpand ? expandPatch : null,
      isTarget: bucket.isTarget,
      fitCount: bucket.fitIds.length,
      verifiedCount: bucket.verifiedIds.length,
      candidateCount: bucket.candidateIds.length,
      totalIds: bucket.totalIds,
      fitIds: bucket.fitIds,
      verifiedIds: bucket.verifiedIds,
      candidateIds: bucket.candidateIds,
      marginalAddCount: marginalAddIds.length,
      marginalAddIds,
    })
  }

  return {
    intent: normIntent,
    hasRoleGoal,
    hasLocationFilter,
    allOpenJobs,
    allOpenIds: allOpenJobs.map(j => j.id),
    roleFitJobs,
    targetJobs,
    targetIds,
    verifiedIds,
    candidateIds,
    readyIds,
    nationwideIds,
    unspecifiedIds,
    annotations,
    cityBreakdown,
  }
}

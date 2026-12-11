import { normalizeJobLocation, resolveCityTokenToId } from './location-normalize.mjs'
import { emptySearchIntent } from './search-intent.mjs'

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

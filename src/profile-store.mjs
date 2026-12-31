import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  applyForgetSourceToCareerState,
  applyLegacyCalibrationToCareerState,
  applyRevokeSourceToCareerState,
  emptyCareerState,
  normalizeCareerData,
  resumeEvidenceIds,
  withFileLock,
} from './career.mjs'
import { emptySearchIntent, intentTargetCitiesForConfig, migrateLegacyGoalToIntent, normalizeSearchIntent } from './search-intent.mjs'
import { normalizeJobNotesMap } from './job-notes.mjs'
import { repairAtsPostingUrl } from './ats-hiring.mjs'
import { currentSubscription } from './company-boards.mjs'
import { validateBoardSource } from './opportunities.mjs'
import { migrateLegacyJobMatchHashes } from './job-triage.mjs'

export const PROFILE_SCHEMA_VERSION = 2
export const LEGACY_SEALED_VERSION = 999
export const BACKUP_TTL_MS = 7 * 24 * 60 * 60 * 1000

export class RevisionConflictError extends Error {
  constructor(expected, actual) {
    super(`Profile state revision conflict (expected ${expected}, found ${actual}).`)
    this.name = 'RevisionConflictError'
    this.status = 409
    this.code = 'REVISION_CONFLICT'
    this.expectedRevision = expected
    this.actualRevision = actual
  }
}

export class ProfileRecoveryError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ProfileRecoveryError'
  }
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

async function fsyncDirBestEffort(dirPath) {
  let handle
  try {
    handle = await open(dirPath, 'r')
    await handle.sync()
  } catch {
    // Some filesystems (e.g. virtual tmpfs/SMB or non-directory sync) disallow dir fsync.
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function writeAtomicText(filePath, content, { mode = 0o600, skipIfExists = false } = {}) {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (skipIfExists) {
    try {
      await stat(filePath)
      return false
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
  }
  const tmpPath = `${filePath}.${randomUUID()}.tmp`
  let handle
  try {
    handle = await open(tmpPath, 'wx', mode)
    await handle.writeFile(content, 'utf8')
    await handle.sync()
    await handle.close()
    handle = null
    await rename(tmpPath, filePath)
    await fsyncDirBestEffort(dir)
    return true
  } finally {
    if (handle) await handle.close().catch(() => {})
    await rm(tmpPath, { force: true }).catch(() => {})
  }
}

async function readOptionalRaw(filePath) {
  try {
    return await readFile(filePath, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

function defaultLegacyControl(defaultConfig) {
  return {
    version: 1,
    config: structuredClone(defaultConfig),
    cursors: {},
    opportunities: [],
    pendingOpportunities: [],
    receipts: [],
    drafts: [],
    jobNotes: {},
    watch: {
      lastRun: null,
      lastBoardRun: null,
      nextRun: null,
      sessionNextRun: null,
      pendingSessionIds: [],
      lastError: null,
      results: [],
    },
  }
}

function normalizeLegacyWatchdogForMigration(raw, defaultConfig) {
  if (!raw) return { state: defaultLegacyControl(defaultConfig), legacyCalibration: null }
  if (raw.version === LEGACY_SEALED_VERSION && raw.migratedTo) {
    throw new ProfileRecoveryError('Legacy watchdog.json was already marked migrated without an active state.json.')
  }
  if (raw.version !== 1) {
    throw new Error('牛马经纪人的工作状态格式不受支持。')
  }
  const state = structuredClone(raw)
  const legacyBricks = Array.isArray(state.workBricks) ? state.workBricks : []
  const legacyOrigins = state.exclusionOrigins && typeof state.exclusionOrigins === 'object' && !Array.isArray(state.exclusionOrigins)
    ? state.exclusionOrigins
    : {}
  const rawConfig = state.config && typeof state.config === 'object' ? state.config : null
  const legacyExclusions = Array.isArray(rawConfig?.evidenceExclusions) ? rawConfig.evidenceExclusions : []
  delete state.workBricks
  delete state.exclusionOrigins

  state.pendingOpportunities = Array.isArray(state.pendingOpportunities)
    ? state.pendingOpportunities.filter(item => item && typeof item === 'object').slice(-30)
    : []
  state.jobNotes = normalizeJobNotesMap(state.jobNotes)
  const hasExplicitTabAuto = Boolean(rawConfig && Object.hasOwn(rawConfig, 'tabAutocomplete'))
  state.config = { ...structuredClone(defaultConfig), ...(rawConfig || {}) }
  state.config.targetCities = Array.isArray(state.config.targetCities) ? state.config.targetCities : []
  delete state.config.evidenceExclusions
  if (!hasExplicitTabAuto) {
    state.config.tabAutocomplete = state.config.sendToModel === true
  }
  if (Array.isArray(state.config?.boards)) {
    const boards = state.config.boards.map(board => {
      const current = currentSubscription(board)
      return current === board ? board : validateBoardSource(current)
    })
    if (boards.some((board, index) => board !== state.config.boards[index])) {
      state.config.boards = [...new Map(boards.map(board => [board.provider + ':' + board.slug, board])).values()]
    }
  }
  for (const job of state.opportunities || []) {
    const url = repairAtsPostingUrl(job)
    if (job && url !== job.url) job.url = url
  }
  const legacyCalibration = (legacyBricks.length || legacyExclusions.length || Object.keys(legacyOrigins).length)
    ? { workBricks: legacyBricks, exclusions: legacyExclusions, exclusionOrigins: legacyOrigins }
    : null
  return { state, legacyCalibration }
}

// Keep the discontinued subscription in the raw profile for rollback, but never activate it.
export const RETIRED_BOARD_SOURCE_ID = 'microsoft:microsoft'

function isRetiredBoard(board) {
  return board?.provider === 'microsoft' && String(board.slug).toLowerCase() === 'microsoft'
}

function emptyRootState(defaultConfig) {
  return {
    schemaVersion: PROFILE_SCHEMA_VERSION,
    revision: 1,
    authEpoch: 0,
    updatedAt: new Date(0).toISOString(),
    career: emptyCareerState(),
    intent: emptySearchIntent(),
    config: structuredClone(defaultConfig),
    cursors: {},
    pendingOpportunities: [],
    receipts: [],
    drafts: [],
    recordings: [],
    discoveryDirections: null,
    triageMeta: null,
    discoveredCompanies: null,
    marketHistory: [],
    interviewNotes: [],
    intakes: [],
    personalSync: null,
    jobFeedback: {},
    jobNotes: {},
    matchHashesMigrated: false,
    freshInstallVersion: null,
    pendingBackupErase: false,
    pendingBackupScrubIds: [],
    watch: {
      lastRun: null,
      lastBoardRun: null,
      nextRun: null,
      sessionNextRun: null,
      pendingSessionIds: [],
      lastError: null,
      results: [],
    },
    catalogRef: null,
    evalsRef: null,
  }
}

function sanitizeOptionalFields(raw) {
  const out = { ...raw }
  if (!out.watch || typeof out.watch !== 'object') {
    out.watch = {
      lastRun: null, lastBoardRun: null, nextRun: null, sessionNextRun: null, pendingSessionIds: [], lastError: null, results: [],
    }
  }
  out.cursors = out.cursors && typeof out.cursors === 'object' ? out.cursors : {}
  out.pendingOpportunities = Array.isArray(out.pendingOpportunities) ? out.pendingOpportunities : []
  out.receipts = Array.isArray(out.receipts) ? out.receipts : []
  out.drafts = Array.isArray(out.drafts) ? out.drafts : []
  out.recordings = Array.isArray(out.recordings) ? out.recordings : []
  out.marketHistory = Array.isArray(out.marketHistory) ? out.marketHistory : []
  out.interviewNotes = Array.isArray(out.interviewNotes) ? out.interviewNotes : []
  out.intakes = Array.isArray(out.intakes) ? out.intakes : []
  out.jobFeedback = out.jobFeedback && typeof out.jobFeedback === 'object' ? out.jobFeedback : {}
  out.jobNotes = normalizeJobNotesMap(out.jobNotes)
  out.matchHashesMigrated = Boolean(out.matchHashesMigrated)
  out.freshInstallVersion = typeof out.freshInstallVersion === 'string' && out.freshInstallVersion.trim()
    ? out.freshInstallVersion.trim()
    : null
  out.pendingBackupErase = Boolean(out.pendingBackupErase)
  out.pendingBackupScrubIds = Array.isArray(out.pendingBackupScrubIds)
    ? [...new Set(out.pendingBackupScrubIds.map(id => String(id || '').trim()).filter(Boolean))]
    : []
  return out
}

function externalizeCatalogJobs(opportunities = []) {
  const newJds = []
  const compact = (Array.isArray(opportunities) ? opportunities : []).map(job => {
    if (!job || typeof job !== 'object') return job
    const jd = typeof job.jd === 'string' ? job.jd : ''
    if (!jd) {
      if ('jd' in job) {
        const { jdHash: _dropOldHash, ...rest } = job
        return { ...rest, jd: '' }
      }
      const { jdHash: _dropOldHash, ...rest } = job
      return rest
    }
    const jdHash = sha256Hex(jd)
    newJds.push({ hash: jdHash, text: jd })
    const { jd: _dropJd, ...rest } = job
    return { ...rest, jdHash }
  })
  const catalogJson = JSON.stringify({ opportunities: compact })
  const catalogHash = sha256Hex(catalogJson)
  return { catalogHash, catalogJson, count: compact.length, jds: newJds }
}

function extractEvalsPayload(view) {
  return {
    jobMatches: view.jobMatches && typeof view.jobMatches === 'object' ? view.jobMatches : {},
    jdProbes: view.jdProbes && typeof view.jdProbes === 'object' ? view.jdProbes : {},
    intels: Array.isArray(view.intels) ? view.intels : [],
    marketInsights: view.marketInsights && typeof view.marketInsights === 'object' ? view.marketInsights : {},
  }
}

export class ProfileStore {
  constructor({ dir, defaultConfig, backupTtlMs = BACKUP_TTL_MS, freshInstallVersion = null } = {}) {
    this.dir = resolve(String(dir || ''))
    this.defaultConfig = structuredClone(defaultConfig)
    this.backupTtlMs = Number.isFinite(backupTtlMs) && backupTtlMs > 0 ? backupTtlMs : BACKUP_TTL_MS
    this.freshInstallVersion = typeof freshInstallVersion === 'string' && freshInstallVersion.trim()
      ? freshInstallVersion.trim()
      : null
    this.stateFile = join(this.dir, 'state.json')
    this.blobsDir = join(this.dir, 'blobs')
    this.backupsDir = join(this.dir, 'backups')
    this.migrationFile = join(this.dir, 'migration.json')
    this.legacyCareerFile = join(this.dir, 'career.json')
    this.legacyWatchdogFile = join(this.dir, 'watchdog.json')
    this.lockTarget = join(this.dir, 'profile')
    this.backupsLockTarget = join(this.dir, 'backups-scrub')

    this.catalogCache = new Map()
    this.evalsCache = new Map()
    this.jdCache = new Map()
  }

  cachePut(map, key, value, maxSize) {
    if (map.has(key)) map.delete(key)
    map.set(key, value)
    while (map.size > maxSize) {
      const oldestKey = map.keys().next().value
      map.delete(oldestKey)
    }
  }

  async writeBlobJson(prefix, hash, jsonText) {
    const file = join(this.blobsDir, `${prefix}-${hash}.json`)
    await writeAtomicText(file, jsonText, { skipIfExists: true })
  }

  async writeJdBlob(hash, text) {
    const file = join(this.blobsDir, `jd-${hash}.txt`)
    await writeAtomicText(file, text, { skipIfExists: true })
    this.cachePut(this.jdCache, hash, text, 8192)
  }

  async readJdBlob(hash) {
    if (!hash) return ''
    if (this.jdCache.has(hash)) {
      const hit = this.jdCache.get(hash)
      this.cachePut(this.jdCache, hash, hit, 8192)
      return hit
    }
    const file = join(this.blobsDir, `jd-${hash}.txt`)
    const text = await readOptionalRaw(file)
    if (text === null) {
      throw new ProfileRecoveryError(`Referenced job description blob missing: jd-${hash}.txt`)
    }
    if (sha256Hex(text) !== hash) {
      throw new ProfileRecoveryError(`Corrupted job description blob checksum mismatch: jd-${hash}.txt`)
    }
    this.cachePut(this.jdCache, hash, text, 8192)
    return text
  }

  async readCatalog(catalogRef, { withJds = true } = {}) {
    if (!catalogRef || !catalogRef.hash) return []
    let compactList = this.catalogCache.get(catalogRef.hash)
    if (!compactList) {
      const file = join(this.blobsDir, `catalog-${catalogRef.hash}.json`)
      const raw = await readOptionalRaw(file)
      if (raw === null) {
        throw new ProfileRecoveryError(`Referenced job catalog blob missing: catalog-${catalogRef.hash}.json`)
      }
      if (sha256Hex(raw) !== catalogRef.hash) {
        throw new ProfileRecoveryError(`Corrupted job catalog checksum mismatch: catalog-${catalogRef.hash}.json`)
      }
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed?.opportunities)) {
        throw new ProfileRecoveryError(`Invalid catalog blob format: catalog-${catalogRef.hash}.json`)
      }
      compactList = parsed.opportunities
      this.cachePut(this.catalogCache, catalogRef.hash, compactList, 4)
    }
    if (!withJds) return compactList.map(job => ({ ...job }))
    const out = []
    for (const job of compactList) {
      if (!job || typeof job !== 'object') continue
      if (job.jdHash) {
        const jd = await this.readJdBlob(job.jdHash)
        const { jdHash: _dropHash, ...rest } = job
        out.push({ ...rest, jd })
      } else {
        out.push({ ...job })
      }
    }
    return out
  }

  async readEvals(evalsRef) {
    if (!evalsRef || !evalsRef.hash) {
      return { jobMatches: {}, jdProbes: {}, intels: [], marketInsights: {} }
    }
    const cached = this.evalsCache.get(evalsRef.hash)
    if (cached) return structuredClone(cached)
    const file = join(this.blobsDir, `evals-${evalsRef.hash}.json`)
    const raw = await readOptionalRaw(file)
    if (raw === null) {
      throw new ProfileRecoveryError(`Referenced evaluation blob missing: evals-${evalsRef.hash}.json`)
    }
    if (sha256Hex(raw) !== evalsRef.hash) {
      throw new ProfileRecoveryError(`Corrupted evaluation checksum mismatch: evals-${evalsRef.hash}.json`)
    }
    const parsed = JSON.parse(raw)
    const normalized = extractEvalsPayload(parsed)
    this.cachePut(this.evalsCache, evalsRef.hash, normalized, 4)
    return structuredClone(normalized)
  }

  async readRootRaw() {
    const rawText = await readOptionalRaw(this.stateFile)
    if (rawText === null) return null
    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch (err) {
      throw new ProfileRecoveryError(`Corrupted profile state.json: ${err.message}`)
    }
    if (!parsed || parsed.schemaVersion !== PROFILE_SCHEMA_VERSION) {
      throw new ProfileRecoveryError(`Unsupported profile state schemaVersion: ${parsed?.schemaVersion}`)
    }
    const career = normalizeCareerData(parsed.career)
    const config = { ...structuredClone(this.defaultConfig), ...(parsed.config || {}) }
    const intent = normalizeSearchIntent(parsed.intent, config)
    config.targetCities = intentTargetCitiesForConfig(intent)
    config.searchTerms = [...intent.searchTerms]
    return sanitizeOptionalFields({
      ...parsed,
      career,
      config,
      intent,
      revision: Number.isInteger(parsed.revision) ? parsed.revision : 1,
      authEpoch: Number.isInteger(parsed.authEpoch) ? parsed.authEpoch : 0,
    })
  }

  async hydrateSnapshot(root, { withCatalog = true, withEvals = true, withJds = true } = {}) {
    const opportunities = withCatalog ? await this.readCatalog(root.catalogRef, { withJds }) : []
    const evals = withEvals
      ? await this.readEvals(root.evalsRef)
      : { jobMatches: {}, jdProbes: {}, intels: [], marketInsights: {} }
    const config = structuredClone(root.config)
    if (Array.isArray(config?.boards)) config.boards = config.boards.filter(board => !isRetiredBoard(board))
    const watch = structuredClone(root.watch)
    if (Array.isArray(watch?.results)) watch.results = watch.results.filter(row => row?.sourceId !== RETIRED_BOARD_SOURCE_ID)
    const view = {
      schemaVersion: root.schemaVersion,
      version: 1,
      revision: root.revision,
      authEpoch: root.authEpoch,
      updatedAt: root.updatedAt,
      career: structuredClone(root.career),
      intent: structuredClone(root.intent),
      config,
      cursors: structuredClone(root.cursors),
      pendingOpportunities: structuredClone(root.pendingOpportunities),
      receipts: structuredClone(root.receipts),
      drafts: structuredClone(root.drafts),
      recordings: structuredClone(root.recordings),
      discoveryDirections: structuredClone(root.discoveryDirections ?? null),
      triageMeta: structuredClone(root.triageMeta ?? null),
      discoveredCompanies: structuredClone(root.discoveredCompanies ?? null),
      marketHistory: structuredClone(root.marketHistory),
      interviewNotes: structuredClone(root.interviewNotes),
      intakes: structuredClone(root.intakes),
      personalSync: structuredClone(root.personalSync ?? null),
      jobFeedback: structuredClone(root.jobFeedback),
      jobNotes: structuredClone(root.jobNotes),
      matchHashesMigrated: Boolean(root.matchHashesMigrated),
      freshInstallVersion: typeof root.freshInstallVersion === 'string' && root.freshInstallVersion.trim()
        ? root.freshInstallVersion.trim()
        : null,
      pendingBackupErase: Boolean(root.pendingBackupErase),
      pendingBackupScrubIds: Array.isArray(root.pendingBackupScrubIds) ? [...root.pendingBackupScrubIds] : [],
      watch,
      opportunities,
      jobMatches: evals.jobMatches,
      jdProbes: evals.jdProbes,
      intels: evals.intels,
      marketInsights: evals.marketInsights,
    }
    return view
  }

  async commitRootAndBlobs(nextView, prevRoot = null, { bumpAuthEpoch = false, touchCatalog = true, touchEvals = true } = {}) {
    await mkdir(this.blobsDir, { recursive: true, mode: 0o700 })
    const {
      opportunities = [],
      jobMatches = {},
      jdProbes = {},
      intels = [],
      marketInsights = {},
      career,
      intent,
      config,
      revision: _dropRev,
      authEpoch: _dropAuth,
      updatedAt: _dropUpd,
      version: _dropLegacyVer,
      ...rest
    } = nextView

    let catalogRef = prevRoot?.catalogRef ?? null
    if (touchCatalog) {
      const { catalogHash, catalogJson, count, jds } = externalizeCatalogJobs(opportunities)
      if (!catalogRef || catalogRef.hash !== catalogHash) {
        for (const item of jds) {
          await this.writeJdBlob(item.hash, item.text)
        }
        if (count > 0) {
          await this.writeBlobJson('catalog', catalogHash, catalogJson)
          const compactList = JSON.parse(catalogJson).opportunities
          this.cachePut(this.catalogCache, catalogHash, compactList, 4)
          catalogRef = { hash: catalogHash, count }
        } else {
          catalogRef = null
        }
      }
    }

    let evalsRef = prevRoot?.evalsRef ?? null
    if (touchEvals) {
      const evalsPayload = extractEvalsPayload({ jobMatches, jdProbes, intels, marketInsights })
      const evalsJson = JSON.stringify(evalsPayload)
      const evalsHash = sha256Hex(evalsJson)
      const isEmptyEvals = Object.keys(evalsPayload.jobMatches).length === 0
        && Object.keys(evalsPayload.jdProbes).length === 0
        && evalsPayload.intels.length === 0
        && Object.keys(evalsPayload.marketInsights).length === 0
      if (isEmptyEvals) {
        evalsRef = null
      } else if (!evalsRef || evalsRef.hash !== evalsHash) {
        await this.writeBlobJson('evals', evalsHash, evalsJson)
        this.cachePut(this.evalsCache, evalsHash, evalsPayload, 4)
        evalsRef = { hash: evalsHash }
      }
    }

    const normIntent = normalizeSearchIntent(intent, config)
    const normConfig = { ...structuredClone(this.defaultConfig), ...(config || {}) }
    normConfig.targetCities = intentTargetCitiesForConfig(normIntent)
    normConfig.searchTerms = [...normIntent.searchTerms]

    const archivedBoards = (prevRoot?.config?.boards ?? []).filter(isRetiredBoard)
    if (archivedBoards.length > 0) {
      normConfig.boards = [...(normConfig.boards ?? []).filter(board => !isRetiredBoard(board)), ...archivedBoards]
    }
    const archivedResults = (prevRoot?.watch?.results ?? []).filter(row => row?.sourceId === RETIRED_BOARD_SOURCE_ID)
    if (archivedResults.length > 0 && rest.watch) {
      rest.watch = { ...rest.watch, results: [...(rest.watch.results ?? []), ...archivedResults] }
    }

    const rootObj = sanitizeOptionalFields({
      ...rest,
      schemaVersion: PROFILE_SCHEMA_VERSION,
      revision: (prevRoot?.revision ?? 0) + 1,
      authEpoch: (prevRoot?.authEpoch ?? 0) + (bumpAuthEpoch ? 1 : 0),
      updatedAt: new Date().toISOString(),
      career: normalizeCareerData(career),
      intent: normIntent,
      config: normConfig,
      catalogRef,
      evalsRef,
    })

    await writeAtomicText(this.stateFile, `${JSON.stringify(rootObj)}\n`)
    await this.pruneUnreachableBlobs(rootObj)
    return rootObj
  }

  async pruneUnreachableBlobs(activeRoot) {
    let entries
    try {
      entries = await readdir(this.blobsDir)
    } catch (err) {
      if (err.code === 'ENOENT') return
      throw err
    }
    const keep = new Set()
    if (activeRoot?.catalogRef?.hash) {
      keep.add(`catalog-${activeRoot.catalogRef.hash}.json`)
      let compact
      try {
        compact = await this.readCatalog(activeRoot.catalogRef, { withJds: false })
      } catch {
        // Never wipe JD blobs when the active catalog cannot be verified safely.
        return
      }
      for (const job of compact) {
        if (job?.jdHash) keep.add(`jd-${job.jdHash}.txt`)
      }
    }
    if (activeRoot?.evalsRef?.hash) {
      keep.add(`evals-${activeRoot.evalsRef.hash}.json`)
    }
    for (const file of entries) {
      if (file.endsWith('.tmp')) continue
      if (!keep.has(file)) {
        await rm(join(this.blobsDir, file), { force: true }).catch(() => {})
      }
    }
  }

  async sealLegacyFiles({ hadCareer, hadWatchdog, migratedAt }) {
    if (hadCareer) {
      await writeAtomicText(this.legacyCareerFile, `${JSON.stringify({
        schemaVersion: LEGACY_SEALED_VERSION,
        migratedTo: 'state.json@v2',
        migratedAt,
      }, null, 2)}\n`)
    }
    if (hadWatchdog) {
      await writeAtomicText(this.legacyWatchdogFile, `${JSON.stringify({
        version: LEGACY_SEALED_VERSION,
        migratedTo: 'state.json@v2',
        migratedAt,
      }, null, 2)}\n`)
    }
  }

  async isLegacyFileSealed(filePath, versionKey) {
    const raw = await readOptionalRaw(filePath)
    if (raw === null) return false
    try {
      const parsed = JSON.parse(raw)
      return parsed?.[versionKey] === LEGACY_SEALED_VERSION && Boolean(parsed?.migratedTo)
    } catch {
      return false
    }
  }

  async scrubResumeFromBackups(resumeId) {
    const cleanId = String(resumeId || '').trim()
    if (!cleanId) return false
    return withFileLock(this.backupsLockTarget, async () => {
      let entries
      try {
        entries = await readdir(this.backupsDir)
      } catch (err) {
        if (err.code === 'ENOENT') return false
        throw err
      }
      let scrubbed = false
      for (const name of entries) {
        const subDir = join(this.backupsDir, name)
        const careerFile = join(subDir, 'career.json')
        const rawCareer = await readOptionalRaw(careerFile)
        if (rawCareer === null) continue
        const parsed = JSON.parse(rawCareer)
        if (!Array.isArray(parsed?.resumes)) continue
        const remaining = parsed.resumes.filter(r => r?.id !== cleanId)
        if (remaining.length === parsed.resumes.length) continue
        scrubbed = true
        if (remaining.length === 0 && !(parsed.evidence?.length) && !(parsed.reflections?.length)) {
          await rm(careerFile, { force: true })
          const manifestFile = join(subDir, 'manifest.json')
          const rawManifest = await readOptionalRaw(manifestFile)
          if (rawManifest !== null) {
            const manifest = JSON.parse(rawManifest)
            manifest.hadCareer = false
            manifest.careerSha256 = null
            await writeAtomicText(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`)
          }
        } else {
          const nextCareer = { ...parsed, resumes: remaining }
          const serialized = `${JSON.stringify(nextCareer, null, 2)}\n`
          await writeAtomicText(careerFile, serialized)
          const manifestFile = join(subDir, 'manifest.json')
          const rawManifest = await readOptionalRaw(manifestFile)
          if (rawManifest !== null) {
            const manifest = JSON.parse(rawManifest)
            manifest.careerSha256 = sha256Hex(serialized)
            await writeAtomicText(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`)
          }
        }
      }
      return scrubbed
    })
  }

  async pruneExpiredBackups(nowMs = Date.now()) {
    return withFileLock(this.backupsLockTarget, async () => {
      let entries
      try {
        entries = await readdir(this.backupsDir)
      } catch (err) {
        if (err.code === 'ENOENT') return 0
        throw err
      }
      let removed = 0
      for (const name of entries) {
        const subDir = join(this.backupsDir, name)
        let migratedMs = NaN
        const rawManifest = await readOptionalRaw(join(subDir, 'manifest.json'))
        if (rawManifest) {
          try {
            const manifest = JSON.parse(rawManifest)
            migratedMs = Date.parse(manifest?.migratedAt || '')
          } catch {}
        }
        if (!Number.isFinite(migratedMs)) {
          const nameMatch = /^legacy-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/i.exec(name)
          if (nameMatch) {
            migratedMs = Date.parse(`${nameMatch[1]}T${nameMatch[2]}:${nameMatch[3]}:${nameMatch[4]}.${nameMatch[5]}Z`)
          }
        }
        if (!Number.isFinite(migratedMs)) {
          try {
            const st = await stat(subDir)
            migratedMs = st.mtimeMs
          } catch {}
        }
        if (Number.isFinite(migratedMs) && nowMs - migratedMs > this.backupTtlMs) {
          await rm(subDir, { recursive: true, force: true })
          removed += 1
        }
      }
      return removed
    })
  }

  async init({ freshInstallVersion = null } = {}) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    return withFileLock(this.lockTarget, () =>
      withFileLock(this.legacyCareerFile, () =>
        withFileLock(this.legacyWatchdogFile, async () => {
          const existingRoot = await this.readRootRaw()
          const migrationRaw = await readOptionalRaw(this.migrationFile)
          const migrationState = migrationRaw ? JSON.parse(migrationRaw) : null

          if (existingRoot) {
            await this.readCatalog(existingRoot.catalogRef, { withJds: true })
            await this.readEvals(existingRoot.evalsRef)
            const careerSealed = await this.isLegacyFileSealed(this.legacyCareerFile, 'schemaVersion')
            const watchdogSealed = await this.isLegacyFileSealed(this.legacyWatchdogFile, 'version')
            if (!careerSealed || !watchdogSealed) {
              await this.sealLegacyFiles({
                hadCareer: !careerSealed,
                hadWatchdog: !watchdogSealed,
                migratedAt: migrationState?.migratedAt || existingRoot.updatedAt || new Date().toISOString(),
              })
            }
            if (migrationState && migrationState.stage !== 'sealed') {
              await writeAtomicText(this.migrationFile, `${JSON.stringify({ ...migrationState, stage: 'sealed' }, null, 2)}\n`)
            }
            let workingRoot = existingRoot
            if (workingRoot.pendingBackupErase) {
              await rm(this.backupsDir, { recursive: true, force: true })
              const view = await this.hydrateSnapshot(workingRoot, { withCatalog: false, withEvals: false, withJds: false })
              view.pendingBackupErase = false
              workingRoot = await this.commitRootAndBlobs(view, workingRoot, { touchCatalog: false, touchEvals: false })
            }
            if (Array.isArray(workingRoot.pendingBackupScrubIds) && workingRoot.pendingBackupScrubIds.length > 0) {
              for (const rid of workingRoot.pendingBackupScrubIds) {
                await this.scrubResumeFromBackups(rid)
              }
              const view = await this.hydrateSnapshot(workingRoot, { withCatalog: false, withEvals: false, withJds: false })
              view.pendingBackupScrubIds = []
              workingRoot = await this.commitRootAndBlobs(view, workingRoot, { touchCatalog: false, touchEvals: false })
            }
            if (!workingRoot.matchHashesMigrated) {
              const view = await this.hydrateSnapshot(workingRoot, { withJds: true })
              const rekeyed = migrateLegacyJobMatchHashes(view.opportunities, view.jobMatches)
              view.matchHashesMigrated = true
              workingRoot = await this.commitRootAndBlobs(view, workingRoot, { touchCatalog: false, touchEvals: rekeyed > 0 })
            }
            await this.pruneExpiredBackups().catch(() => {})
            return workingRoot
          }

          let rawCareerText = await readOptionalRaw(this.legacyCareerFile)
          let rawWatchdogText = await readOptionalRaw(this.legacyWatchdogFile)

          if (migrationState?.backupDir && (!rawCareerText || !rawWatchdogText)) {
            const bkCareer = await readOptionalRaw(join(migrationState.backupDir, 'career.json'))
            const bkWatchdog = await readOptionalRaw(join(migrationState.backupDir, 'watchdog.json'))
            if (bkCareer !== null && rawCareerText === null) rawCareerText = bkCareer
            if (bkWatchdog !== null && rawWatchdogText === null) rawWatchdogText = bkWatchdog
          }

          const hasLegacy = rawCareerText !== null || rawWatchdogText !== null
          if (!hasLegacy) {
            const createdAt = new Date().toISOString()
            const resolvedFreshVersion = !migrationState
              ? ((typeof freshInstallVersion === 'string' && freshInstallVersion.trim())
                || this.freshInstallVersion
                || '0.2.0')
              : null
            const fresh = {
              ...emptyRootState(this.defaultConfig),
              freshInstallVersion: resolvedFreshVersion,
              matchHashesMigrated: true,
            }
            await writeAtomicText(this.stateFile, `${JSON.stringify(fresh)}\n`)
            await this.sealLegacyFiles({ hadCareer: true, hadWatchdog: true, migratedAt: createdAt })
            return fresh
          }

          let parsedCareer = null
          if (rawCareerText !== null) {
            try {
              parsedCareer = JSON.parse(rawCareerText)
            } catch (err) {
              throw new ProfileRecoveryError(`Corrupted legacy career.json during migration: ${err.message}`)
            }
            if (parsedCareer?.schemaVersion === LEGACY_SEALED_VERSION && parsedCareer?.migratedTo && !migrationState?.backupDir) {
              throw new ProfileRecoveryError('Legacy career.json is already sealed, but state.json is missing.')
            }
          }

          let parsedWatchdog = null
          if (rawWatchdogText !== null) {
            try {
              parsedWatchdog = JSON.parse(rawWatchdogText)
            } catch (err) {
              throw new ProfileRecoveryError(`Corrupted legacy watchdog.json during migration: ${err.message}`)
            }
            if (parsedWatchdog?.version === LEGACY_SEALED_VERSION && parsedWatchdog?.migratedTo && !migrationState?.backupDir) {
              throw new ProfileRecoveryError('Legacy watchdog.json is already sealed, but state.json is missing.')
            }
          }

          const career = parsedCareer ? normalizeCareerData(parsedCareer) : emptyCareerState()
          const { state: watchdog, legacyCalibration } = normalizeLegacyWatchdogForMigration(parsedWatchdog, this.defaultConfig)
          const migratedAt = new Date().toISOString()

          const backupDir = migrationState?.backupDir || join(this.backupsDir, `legacy-${migratedAt.replace(/[:.]/g, '-')}`)
          await mkdir(backupDir, { recursive: true, mode: 0o700 })
          const manifest = {
            version: 1,
            stage: 'staged',
            migratedAt,
            backupDir,
            hadCareer: rawCareerText !== null,
            hadWatchdog: rawWatchdogText !== null,
            careerSha256: rawCareerText !== null ? sha256Hex(rawCareerText) : null,
            watchdogSha256: rawWatchdogText !== null ? sha256Hex(rawWatchdogText) : null,
          }
          await writeAtomicText(join(backupDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { skipIfExists: true })
          if (rawCareerText !== null) await writeAtomicText(join(backupDir, 'career.json'), rawCareerText, { skipIfExists: true })
          if (rawWatchdogText !== null) await writeAtomicText(join(backupDir, 'watchdog.json'), rawWatchdogText, { skipIfExists: true })
          await writeAtomicText(this.migrationFile, `${JSON.stringify(manifest, null, 2)}\n`)

          if (legacyCalibration) {
            applyLegacyCalibrationToCareerState(career, legacyCalibration, migratedAt)
          }
          const intent = migrateLegacyGoalToIntent({
            goal: watchdog.config?.goal || '',
            searchTerms: watchdog.config?.searchTerms || [],
            targetCities: watchdog.config?.targetCities || [],
          })
          const migratedView = {
            ...emptyRootState(this.defaultConfig),
            ...watchdog,
            career,
            intent,
            matchHashesMigrated: true,
          }
          migrateLegacyJobMatchHashes(migratedView.opportunities, migratedView.jobMatches)
          const committed = await this.commitRootAndBlobs(migratedView, null)
          await writeAtomicText(this.migrationFile, `${JSON.stringify({ ...manifest, stage: 'committed' }, null, 2)}\n`)
          await this.sealLegacyFiles({ hadCareer: true, hadWatchdog: true, migratedAt })
          await writeAtomicText(this.migrationFile, `${JSON.stringify({ ...manifest, stage: 'sealed' }, null, 2)}\n`)
          return committed
        })))
  }

  async snapshot({ withJds = true } = {}) {
    const root = await this.readRootRaw()
    if (!root) throw new ProfileRecoveryError('Profile store is not initialized.')
    return this.hydrateSnapshot(root, { withJds })
  }

  async transact(mutator, { expectedRevision = null, bumpAuthEpoch = false, withCatalog = true, withEvals = true, withJds = true } = {}) {
    if (withCatalog && !withJds) {
      throw new Error('ProfileStore.transact requires withJds=true when withCatalog=true.')
    }
    return withFileLock(this.lockTarget, async () => {
      const root = await this.readRootRaw()
      if (!root) throw new ProfileRecoveryError('Profile store is not initialized.')
      if (expectedRevision !== null && root.revision !== expectedRevision) {
        throw new RevisionConflictError(expectedRevision, root.revision)
      }
      const view = await this.hydrateSnapshot(root, { withCatalog, withEvals, withJds })
      const prevRevision = root.revision
      const mutatorResult = await mutator(view, root)
      if (view.revision !== prevRevision && expectedRevision !== null) {
        throw new RevisionConflictError(expectedRevision, view.revision)
      }
      const nextRoot = await this.commitRootAndBlobs(view, root, {
        bumpAuthEpoch,
        touchCatalog: withCatalog,
        touchEvals: withEvals,
      })
      return { root: nextRoot, view, result: mutatorResult }
    })
  }

  careerEngine() {
    return {
      readCareer: async () => {
        const root = await this.readRootRaw()
        if (!root) return emptyCareerState()
        return structuredClone(root.career)
      },
      transactCareer: async (change, timestampFn) => {
        const { result } = await this.transact((view) => {
          const ts = timestampFn ? timestampFn() : new Date().toISOString()
          const out = change(view.career, ts)
          view.career = out.state
          return out.out
        }, { withCatalog: false, withEvals: false, withJds: false })
        return result
      },
    }
  }

  async forgetSourceAtomic({ sourceId, erase = false, isRecordingSource = false, rawRecId = '', sessionSourceId = 'dsh-session', now = new Date().toISOString() }) {
    return this.transact(async (view) => {
      const coreBefore = view.career
      const forgottenEvidenceIds = new Set(
        (coreBefore.evidence ?? []).filter(ev => ev.sourceId === sourceId).map(ev => ev.id),
      )
      const forgottenResumeIds = new Set(
        (coreBefore.resumes ?? [])
          .filter(r => [...resumeEvidenceIds(coreBefore.resumes, r.id)].some(eid => forgottenEvidenceIds.has(eid)))
          .map(r => r.id),
      )
      if (erase) {
        applyForgetSourceToCareerState(view.career, sourceId, now)
      } else {
        applyRevokeSourceToCareerState(view.career, sourceId, now)
      }

      view.drafts = []
      if (erase) {
        view.jobMatches = {}
        view.triageMeta = null
        view.jdProbes = {}
        view.discoveryDirections = null
        view.discoveredCompanies = null
        view.intels = (view.intels ?? []).filter(row => {
          if (!row) return false
          if (!Array.isArray(row.sourceIds)) return false
          if (row.sourceIds.includes(sourceId)) return false
          if (Array.isArray(row.evidenceIds) && row.evidenceIds.some(eid => forgottenEvidenceIds.has(eid))) return false
          if (row.resumeId && forgottenResumeIds.has(row.resumeId)) return false
          return true
        })
        if (view.marketInsights && typeof view.marketInsights === 'object') {
          const kept = {}
          for (const [scopeKey, entry] of Object.entries(view.marketInsights)) {
            const prov = entry?.provenance
            if (!prov || !Array.isArray(prov.sourceIds)) continue
            if (prov.sourceIds.includes(sourceId)) continue
            if (Array.isArray(prov.evidenceIds) && prov.evidenceIds.some(eid => forgottenEvidenceIds.has(eid))) continue
            if (prov.resumeId && forgottenResumeIds.has(prov.resumeId)) continue
            kept[scopeKey] = entry
          }
          view.marketInsights = kept
        }
      } else if (view.discoveryDirections) {
        const dirProv = view.discoveryDirections.provenance
        if (
          !dirProv
          || !Array.isArray(dirProv.sourceIds)
          || dirProv.sourceIds.includes(sourceId)
          || (Array.isArray(dirProv.evidenceIds) && dirProv.evidenceIds.some(eid => forgottenEvidenceIds.has(eid)))
          || (dirProv.resumeId && forgottenResumeIds.has(dirProv.resumeId))
        ) {
          view.discoveryDirections = null
        }
      }
      if (sourceId === sessionSourceId) {
        view.cursors = {}
        if (view.watch) view.watch = { ...view.watch, sessionNextRun: null, pendingSessionIds: [] }
      }
      if (sourceId === 'transcript' && erase) view.interviewNotes = []
      if (isRecordingSource && erase) {
        view.recordings = (view.recordings ?? []).filter(row => row.sourceId !== rawRecId)
        view.interviewNotes = (view.interviewNotes ?? []).filter(row => row.recordingSourceId !== rawRecId && row.sourceId !== sourceId)
      }
      if (erase) {
        view.pendingBackupErase = true
      }
      return { forgottenEvidenceIds, forgottenResumeIds }
    }, { bumpAuthEpoch: true }).then(async out => {
      if (erase) {
        await withFileLock(this.backupsLockTarget, () => rm(this.backupsDir, { recursive: true, force: true }))
        await this.transact(view => {
          view.pendingBackupErase = false
        }, { withCatalog: false, withEvals: false, withJds: false })
      }
      return out
    })
  }

  async deleteResumeWithBackupScrub(resumeId, deleteFn) {
    const cleanId = String(resumeId || '').trim()
    if (!cleanId) return deleteFn()
    await this.transact(view => {
      const list = Array.isArray(view.pendingBackupScrubIds) ? view.pendingBackupScrubIds : []
      if (!list.includes(cleanId)) view.pendingBackupScrubIds = [...list, cleanId]
    }, { withCatalog: false, withEvals: false, withJds: false })
    let deleted
    try {
      deleted = await deleteFn()
    } catch (err) {
      await this.transact(view => {
        if (Array.isArray(view.pendingBackupScrubIds)) {
          view.pendingBackupScrubIds = view.pendingBackupScrubIds.filter(id => id !== cleanId)
        }
      }, { withCatalog: false, withEvals: false, withJds: false }).catch(() => {})
      throw err
    }
    await this.scrubResumeFromBackups(cleanId)
    await this.transact(view => {
      if (Array.isArray(view.pendingBackupScrubIds)) {
        view.pendingBackupScrubIds = view.pendingBackupScrubIds.filter(id => id !== cleanId)
      }
    }, { withCatalog: false, withEvals: false, withJds: false })
    return deleted
  }
}

export async function readProfileDiskState(profileDir, defaultConfig = {}) {
  const store = new ProfileStore({ dir: profileDir, defaultConfig })
  return store.snapshot({ withJds: true })
}

export async function mutateProfileDiskState(profileDir, mutator, defaultConfig = {}) {
  const store = new ProfileStore({ dir: profileDir, defaultConfig })
  const { view } = await store.transact(mutator, { withJds: true })
  return view
}

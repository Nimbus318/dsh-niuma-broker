import { normalizeSearchIntent } from './search-intent.mjs'
import { normalizePublishedAt } from './job-publication.mjs'
import { createHash } from 'node:crypto'
import { boardSourceId, canProbeDomesticClosure, collectOpportunities, invalidateOpportunityEvaluations, MAX_SOURCES, mergeListedSalary, probeDomesticOpportunityStatuses, validateBoardSource } from './opportunities.mjs'
import {
  extractEvidence, isLowSignalEpisode, modelRoute, observedInputs,
  resolveSessionProjects, SESSION_SOURCE, WORKSPACE_SCOPE_PREFIX,
} from './watch.mjs'
import { companyHiringBoards, findNamedCompanyBoards, hiringScopesFromText, parseBoardInput } from './company-boards.mjs'
import { buildPatrolSearchProfile, resolveCachedJobMatch } from './job-triage.mjs'
import { analyzeMarketCorpus, recordMarketHistorySnapshot, shouldAutoRefreshMarketInsight } from './market-insights.mjs'
import {
  normalizeRecordingList, normalizeRecordingNotice, normalizeRecordingSource,
  normalizeTranscript, RECORDING_PREFIX, RECORDING_PROJECT, workRecordingInputs,
} from './recordings.mjs'
import { CN_PROVIDERS, isShareableEvidence } from './host-provenance.mjs'
import { pruneJobNotes, hasUserJobNote } from './job-notes.mjs'

const MINUTE = 60_000
export const RUN_SCOPES = new Set(['all', 'boards', 'sessions'])

function boardPatrolConfigKey(cfg, intent) {
  const { includeCities, remotePolicy } = normalizeSearchIntent(intent, cfg);
  return JSON.stringify({
    goal: String(cfg?.goal || '').trim(),
    searchTerms: Array.isArray(cfg?.searchTerms) ? cfg.searchTerms : [],
    hiringScope: String(cfg?.hiringScope || ''),
    discoverFromWeb: Boolean(cfg?.discoverFromWeb),
    includeCities, remotePolicy,
    boards: (cfg?.boards ?? []).map(boardSourceId).sort(),
  })
}

function recordingGrant(core, id) {
  return core.sources.find(source =>
    source.id === RECORDING_PREFIX + id && !source.revokedAt && source.projects.includes(RECORDING_PROJECT))
}

function recordingMeta({ id, name, work, interview }) {
  return { id, name, work, interview }
}

/**
 * Coordinates background/manual session distillation, career board patrols,
 * transcript recordings ingestion, and periodic watch cycles.
 */
export function createHostWatch(deps) {
  const {
    ctx,
    store,
    optionalService,
    resolveProjects,
    getControl,
    isClosed,
    getRevision,
    getCurrentMode,
    getRun,
    setRun,
    getWakeAt,
    setWakeAt,
    pendingTurns,
    recordingSources,
    getMarketInsightRun,
    getLastAutoInsightAttemptAt,
    SOURCES,
    MAX_RECORDINGS,
    defaultHistoryDays,
    canIngest,
    isEvidenceGranted = null,
    invalidate,
    exclusive,
    commit,
    publish,
    activeLocale,
    defaultModelRoute,
    llmCallConfig,
    triage,
    mergeBoards,
    generateMarketInsight,
    buildMarketSnapshotContext,
    marketMissingSkills,
    resumeFor,
    string,
    bool,
  } = deps

  function recordingSummary(core) {
    const control = getControl()
    const queue = control.recordings ?? []
    const catalog = new Map((control.recordingSources ?? []).map(source => [source.id, source]))
    for (const source of recordingSources.values()) catalog.set(source.id, recordingMeta(source))
    const sources = [...catalog.values()].map(source => {
      const records = queue.filter(row => row.sourceId === source.id)
      return {
        ...source,
        enabled: !!recordingGrant(core, source.id),
        available: recordingSources.has(source.id),
        pendingWork: records.filter(row => row.kind === 'work' && row.status === 'pending').length,
        lastReceivedAt: records.reduce((last, row) => row.receivedAt > last ? row.receivedAt : last, '') || undefined,
      }
    })
    const interviews = queue.filter(row => row.kind === 'interview' && row.status === 'pending' && recordingGrant(core, row.sourceId))
      .sort((first, second) => second.occurredAt.localeCompare(first.occurredAt)).slice(0, 40).map(row => ({
        id: row.id,
        title: row.title,
        occurredAt: row.occurredAt,
        round: row.round,
        status: row.status,
        opportunityId: control.opportunities.some(job => job.id === row.opportunityId) ? row.opportunityId : undefined,
        sourceName: catalog.get(row.sourceId)?.name ?? row.sourceId,
        available: recordingSources.has(row.sourceId),
      }))
    return { sources, interviews }
  }

  async function setRecordingSource(id, enabled) {
    id = string(id, 63, '录音来源')
    bool(enabled, '录音来源')
    const source = recordingSources.get(id)
    const previous = recordingGrant(await store.summary(), id)
    if (enabled && !source) throw new Error('这个录音插件当前未运行。')
    if (enabled === !!previous) return { enabled }
    invalidate()
    if (enabled) await store.authorizeSource({ id: RECORDING_PREFIX + id, projects: [RECORDING_PROJECT] })
    else await store.revokeSource(RECORDING_PREFIX + id)
    await commit(next => {
      if (source) next.recordingSources = [...(next.recordingSources ?? []).filter(item => item.id !== id), recordingMeta(source)]
      if (!enabled) next.drafts = []
    })
    if (enabled && getCurrentMode() !== 'off') setWakeAt(Date.now())
    publish('recording.source-changed', { sourceId: id, enabled })
    return { enabled }
  }

  function appendRecordings(state, records) {
    const entries = state.recordings ??= []
    const known = new Set(entries.map(row => row.id))
    const additions = []
    for (const row of records) {
      if (known.has(row.id) || entries.length >= MAX_RECORDINGS) continue
      const entry = { ...row, status: 'pending', receivedAt: new Date().toISOString() }
      entries.push(entry)
      additions.push(entry)
      known.add(row.id)
    }
    return additions
  }

  function registerTranscriptSource(input) {
    const source = normalizeRecordingSource(input)
    if (recordingSources.has(source.id) || recordingSources.size >= 16) throw new Error('录音插件来源已注册或数量超限。')
    recordingSources.set(source.id, source)
    return Object.freeze({
      publish: notice => exclusive(async () => {
        if (isClosed() || recordingSources.get(source.id) !== source) return { status: 'unavailable' }
        const core = await store.summary()
        if (core.mode === 'off') return { status: 'paused' }
        const grant = recordingGrant(core, source.id)
        if (!grant) return { status: 'unapproved' }
        const row = normalizeRecordingNotice(source, notice)
        if (grant.forgottenAt && row.occurredAt <= grant.forgottenAt) return { status: 'unapproved' }
        const control = getControl()
        const prior = (control.recordings ?? []).find(item => item.id === row.id)
        if (prior) return { id: row.id, status: 'duplicate' }
        if ((control.recordings?.length ?? 0) >= MAX_RECORDINGS) return { status: 'queue-full' }
        await commit(next => { appendRecordings(next, [row]) })
        setWakeAt(Math.min(getWakeAt() ?? Infinity, Date.now() + MINUTE))
        publish('recording.received', { sourceId: source.id, recordingId: row.id, kind: row.kind })
        return { id: row.id, status: 'queued' }
      }),
      dispose: () => {
        if (recordingSources.get(source.id) !== source) return
        recordingSources.delete(source.id)
        invalidate()
      },
    })
  }

  async function consumeEvidence(events, allowReflections) {
    const newBricks = []
    for (const { event, reflection, brick } of events) {
      let evidence
      if (event) {
        const saved = await store.ingestEvents([event])
        evidence = saved.evidence[0] ?? (saved.duplicates
          ? (await store.summary()).evidence.find(row => row.eventId === event.id && row.sourceId === event.sourceId
            && row.projectId === event.projectId && ['pending', 'approved'].includes(row.status))
          : undefined)
        if (saved.accepted) publish('evidence.proposed', { eventId: event.id, count: saved.evidence.length })
      }
      if (brick) newBricks.push(brick)
      if (reflection && allowReflections && (evidence || (reflection.sourceId && reflection.projectId))) {
        const id = createHash('sha256').update(reflection.id).digest('hex')
        await store.recordReflection({
          ...reflection,
          id,
          evidenceIds: evidence ? [evidence.id] : [],
        }, { actor: 'model' })
      }
    }
    if (newBricks.length) {
      const rolled = await store.ingestBricksAndRollup(newBricks, { locale: activeLocale() })
      for (const ev of rolled.rolledUp ?? []) {
        publish('evidence.proposed', { eventId: ev.eventId, count: 1 })
      }
    }
  }

  async function scanSessions(core, current, signal, pending, { explicitManual = false } = {}) {
    if (current.config.watchSessions === false) {
      return { proposals: [], cursors: {}, results: [{ sourceId: SESSION_SOURCE, status: 'skipped', reason: 'disabled' }] }
    }
    const grant = core.sources.find(row => row.id === SESSION_SOURCE && !row.revokedAt)
    if (!grant) {
      return { proposals: [], cursors: {}, results: [{ sourceId: SESSION_SOURCE, status: 'skipped', reason: 'no_scope' }] }
    }
    if (!current.config.sendToModel && !explicitManual) {
      return { proposals: [], cursors: {}, results: [{ sourceId: SESSION_SOURCE, status: 'skipped', reason: 'no_model_auth' }] }
    }
    const effectiveModel = current.config.model || await defaultModelRoute()
    const providerAvailable = (() => {
      if (!effectiveModel) return false
      try {
        const { provider } = modelRoute(effectiveModel)
        const providers = ctx.llm?.listProviders?.()
        return !Array.isArray(providers) || providers.some(item => item.id === provider)
      } catch {
        return false
      }
    })()
    if (!providerAvailable) {
      return {
        proposals: [],
        cursors: {},
        results: [{
          sourceId: SESSION_SOURCE,
          status: 'error',
          error: activeLocale() === 'en' ? 'No available AI model configured.' : '尚未配置可用 AI 模型，无法提炼工作成果。',
        }],
        backlog: false,
        finished: new Set(),
      }
    }
    const all = grant.projects.includes('*')
    const workspaceScoped = grant.projects.some(project => project.startsWith(WORKSPACE_SCOPE_PREFIX))
    const scope = workspaceScoped ? resolveProjects(grant) : new Set(grant.projects)
    const candidates = all || workspaceScoped
      ? (await ctx.sessionQuery.listSessions(signal)).flatMap(({ header }) =>
        !header.origin && (all || scope.has(header.id)) ? [header.id] : [])
      : grant.projects.slice()
    const seen = [], cursors = Object.create(null), results = [], finished = new Set()
    const since = Math.max(current.config.historyDays == null ? 0 : Date.now() - current.config.historyDays * 86_400_000,
      grant.forgottenAt ? Date.parse(grant.forgottenAt) + 1 : 0)
    const cursorValue = id => Object.hasOwn(current.cursors, id) ? current.cursors[id] : -1
    // Least recently checked first so a busy conversation cannot starve others.
    candidates.sort((a, b) => (cursorValue(a)?.checkedAt ?? 0) - (cursorValue(b)?.checkedAt ?? 0))
    const priority = new Set(candidates.filter(id => pending.has(id)).slice(0, 4))
    const ordered = [...priority, ...candidates.filter(id => !priority.has(id))]
    for (const id of ordered.slice(0, 40)) {
      signal.throwIfAborted()
      if (seen.length >= 16) break
      try {
        const snapshot = await ctx.sessionQuery.readSession(id, signal)
        signal.throwIfAborted()
        const after = cursorValue(id)?.seq ?? -1
        if (snapshot.session.origin) {
          cursors[id] = { seq: after, checkedAt: Date.now() }
          finished.add(id)
          continue
        }
        const found = observedInputs(snapshot, after, since, Math.min(priority.has(id) ? 4 : 16, 16 - seen.length))
        seen.push(...found.result)
        cursors[id] = { seq: found.through, checkedAt: Date.now(), more: found.more }
        if (!found.more) finished.add(id)
      } catch {
        signal.throwIfAborted()
        results.push({ sourceId: SESSION_SOURCE, id, status: 'error', error: '无法读取此会话。' })
        cursors[id] = { seq: cursorValue(id)?.seq ?? -1, checkedAt: Date.now() }
        finished.add(id)
      }
    }
    signal.throwIfAborted()
    const latestMembership = workspaceScoped ? resolveProjects(grant) : undefined
    const allowed = all || !latestMembership ? seen : seen.filter(row => latestMembership.has(row.projectId))
    const keptForLlm = allowed.filter(row => !isLowSignalEpisode(row))
    const careerContext = {
      goal: current.config.goal,
      searchTerms: current.config.searchTerms,
      missingSkills: marketMissingSkills(current),
    }
    const proposals = keptForLlm.length && effectiveModel
      ? await extractEvidence(
        ctx.llm,
        llmCallConfig(current.config, effectiveModel, explicitManual ? { sendToModel: true } : {}),
        keptForLlm,
        signal,
        false,
        activeLocale(),
        { careerContext, careerLevel: current.config.careerLevel, exclusions: core.exclusions ?? [] },
      )
      : []
    const backlog = candidates.some(id => (pending.has(id) && !finished.has(id))
      || (cursors[id] ?? cursorValue(id))?.more || !(cursors[id] ?? cursorValue(id))?.checkedAt)
    const achievements = proposals.filter(p => Boolean(p?.event)).length
    const reflections = proposals.filter(p => Boolean(p?.reflection) && !p?.event).length
    results.push({
      sourceId: SESSION_SOURCE,
      status: 'ok',
      count: allowed.length,
      proposed: proposals.length,
      achievements,
      reflections,
    })
    return { proposals, cursors, results, backlog, finished }
  }

  async function scanBoards(config, signal, core = null) {
    const patrolConfigKey = boardPatrolConfigKey(config, getControl().intent)
    const sources = config.boards
    let discovered = [], notices = []
    const primaryResume = core ? resumeFor(core.resumes, undefined, core.defaultMasterTrackId) : null
    const primaryResumeText = primaryResume
      ? (await store.exportResume(primaryResume.id).catch(() => '')).slice(0, 3500)
      : ''
    const control = getControl()
    const patrolProfile = buildPatrolSearchProfile({
      resumeText: primaryResumeText,
      intent: control.intent ?? control.config.intent ?? null,
      goal: config.goal,
      searchTerms: config.searchTerms,
      targetCities: config.targetCities,
      evidence: (core?.evidence ?? []).filter(item => !isEvidenceGranted || isEvidenceGranted(core, item)),
      feedback: control.jobFeedback ?? {},
    })
    // 100% filtered user-owned queries (excluding avoidHints, cities, channels, and company names).
    // When >6 filtered terms exist, anchor the top 2 and rotate the remaining filtered pool across patrol cycles.
    const filteredPool = Array.isArray(patrolProfile.effectiveQueries)
      ? patrolProfile.effectiveQueries
      : patrolProfile.expandedQueries
    let queryKeywords = filteredPool.slice(0, 6)
    if (filteredPool.length > 6) {
      const anchors = filteredPool.slice(0, 2)
      const tail = filteredPool.slice(2)
      const rot = Number(control.watch?.queryRotation || 0) % tail.length
      const rotated = [...tail.slice(rot), ...tail.slice(0, rot)].slice(0, 4)
      queryKeywords = [...anchors, ...rotated]
    }
    if (config.discoverFromWeb && !sources.length && queryKeywords.length) {
      const goalAndTerms = `${config.goal || ''} ${queryKeywords.join(' ')} ${(config.targetCities || []).join(' ')}`
      const wantsDomestic = /[\u4e00-\u9fff]|china|shanghai|beijing|shenzhen|hangzhou|guangzhou|chengdu/i.test(goalAndTerms)
      const configuredScopes = ['experienced', 'campus'].includes(config.hiringScope) ? [config.hiringScope] : []
      const goalScopes = hiringScopesFromText(config.goal)
      const effectiveScopes = goalScopes.length ? goalScopes : configuredScopes
      if (wantsDomestic) {
        const seeds = ['字节跳动', '腾讯', '美团', '智谱 AI', 'MiniMax']
        discovered.push(...seeds.flatMap(name => findNamedCompanyBoards(name).flatMap(board => companyHiringBoards(board, effectiveScopes))).map(validateBoardSource))
      }
      const web = optionalService('web')
      const terms = queryKeywords.slice(0, 6).join(' ').slice(0, 200)
      try {
        if (!web) throw new Error('unavailable')
        const effectiveModel = config.model || await defaultModelRoute()
        const response = await web.search({
          query: `${terms} jobs (site:job-boards.greenhouse.io OR site:jobs.ashbyhq.com OR site:jobs.lever.co OR site:jobs.feishu.cn OR site:app.mokahr.com)`,
          maxResults: 20, ...(effectiveModel ? { llmProvider: modelRoute(effectiveModel).provider } : {}),
        }, AbortSignal.any([signal, AbortSignal.timeout(18_000)]))
        const candidates = response.sources.flatMap(entry => {
          if (!entry.url?.startsWith('https://')) return []
          const board = parseBoardInput(entry.url)
          if (!board) return []
          return (effectiveScopes.length ? companyHiringBoards(board, effectiveScopes) : [board]).map(validateBoardSource)
        })
        discovered = [...new Map([...discovered, ...candidates].map(source => [boardSourceId(source), source])).values()].slice(0, 8)
        notices = [{ sourceId: 'dsh-web-search', status: 'ok', count: discovered.length }]
      } catch {
        signal.throwIfAborted()
        if (!discovered.length) notices = [{ sourceId: 'dsh-web-search', status: 'error', error: 'DSH 网页搜索未返回可用结果。' }]
      }
    }
    const latestControl = getControl()
    const existingJdIds = new Set(
      (latestControl.opportunities ?? [])
        .filter(job => job?.id && !job.jdPreview && typeof job.jd === 'string' && job.jd.trim().length > 0)
        .map(job => job.id),
    )
    const result = await collectOpportunities([...sources, ...discovered], { keywords: queryKeywords, existingJdIds, signal,
      careersIntent: normalizeSearchIntent(control.intent, config) })
    const priorityIds = new Set(
      (latestControl.opportunities ?? [])
        .filter(job => {
          if (!job?.id || job.closedAt) return false
          const m = latestControl.jobMatches?.[job.id]
          return Boolean(m && m.tier !== 'skip' && m.rubric?.D !== 0)
        })
        .map(job => job.id),
    )
    const closureProbes = await probeDomesticOpportunityStatuses(latestControl.opportunities ?? [], {
      incoming: result.opportunities,
      results: result.results,
      priorityIds,
      signal,
    }).catch(() => Object.create(null))
    return { ...result, closureProbes, discovered, patrolProfile, patrolConfigKey, results: [...notices, ...result.results] }
  }

  async function recordingCall(signal, operation) {
    const deadline = signal ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000)
    deadline.throwIfAborted()
    let abort
    try {
      return await Promise.race([
        new Promise((_, reject) => {
          abort = () => reject(deadline.reason)
          deadline.addEventListener('abort', abort, { once: true })
        }),
        Promise.resolve().then(() => { deadline.throwIfAborted(); return operation(deadline) }),
      ])
    } finally {
      deadline.removeEventListener('abort', abort)
    }
  }

  async function loadRecording(row, source, signal) {
    const content = await recordingCall(signal, deadline => source.readTranscript(row.recordingId, { signal: deadline }))
    return normalizeTranscript(content)
  }

  async function scanRecordings(core, current, signal, { explicitManual = false } = {}) {
    const distillWork = core.mode !== 'off' && current.config.watchSessions !== false
    const approved = [...recordingSources.values()].flatMap(source => {
      const grant = recordingGrant(core, source.id)
      return grant ? [{ source, grant }] : []
    })
    const discovered = [], results = []
    // An unlimited chat scope does not change the recording lookback.
    const historyStart = Date.now() - (current.config.historyDays ?? defaultHistoryDays) * 86_400_000
    await Promise.all(approved.map(async ({ source, grant }) => {
      if (!source.listRecordings) return
      if (!distillWork && !source.interview) return
      const cutoff = Math.max(historyStart, grant.forgottenAt ? Date.parse(grant.forgottenAt) + 1 : 0)
      const since = new Date(cutoff).toISOString()
      try {
        const list = await recordingCall(signal, deadline => source.listRecordings({ since, limit: 40, signal: deadline }))
        discovered.push(
          ...normalizeRecordingList(source, list).filter(row =>
            row.occurredAt >= since && (distillWork || row.kind !== 'work'),
          ),
        )
      } catch {
        signal.throwIfAborted()
        results.push({ sourceId: RECORDING_PREFIX + source.id, status: 'error', error: '录音插件未返回转写清单。' })
      }
    }))
    const approvedIds = new Set(approved.map(({ source }) => source.id))
    const rows = { recordings: (current.recordings ?? []).map(row => ({ ...row })) }
    const additions = appendRecordings(rows, discovered)
    const work = []
    const effectiveModel = current.config.model || await defaultModelRoute()
    if (distillWork && (current.config.sendToModel || explicitManual) && effectiveModel) {
      const queued = rows.recordings.filter(row => row.kind === 'work' && row.status === 'pending' && approvedIds.has(row.sourceId))
        .sort((left, right) => (left.lastAttemptAt ?? '').localeCompare(right.lastAttemptAt ?? '') || left.occurredAt.localeCompare(right.occurredAt))
      for (const row of queued.slice(0, 2)) {
        signal.throwIfAborted()
        try {
          const source = recordingSources.get(row.sourceId)
          if (!source) continue
          const pieces = workRecordingInputs(row, source, await loadRecording(row, source, signal))
          const careerContext = {
            goal: current.config.goal,
            searchTerms: current.config.searchTerms,
            missingSkills: marketMissingSkills(current),
          }
          const proposals = pieces.length
            ? await extractEvidence(
              ctx.llm,
              llmCallConfig(current.config, effectiveModel, explicitManual ? { sendToModel: true } : {}),
              pieces,
              signal,
              true,
              activeLocale(),
              { careerContext, careerLevel: current.config.careerLevel, exclusions: core.exclusions ?? [] },
            )
            : []
          work.push({ id: row.id, proposals })
        } catch {
          signal.throwIfAborted()
          work.push({ id: row.id, proposals: null })
          results.push({ sourceId: RECORDING_PREFIX + row.sourceId, status: 'error', error: '工作转写整理未完成，将在后续检查重试。' })
        }
      }
    }
    return { additions, work, results }
  }

  async function tick(manual = false, { scope = 'all', explicitManual = false } = {}) {
    if (isClosed() || getRun()) return { running: getRun() !== null }
    const control = getControl()
    const runScope = RUN_SCOPES.has(scope) ? scope : 'all'
    const wantSessions = runScope === 'all' || runScope === 'sessions'
    const wantBoards = runScope === 'all' || runScope === 'boards'
    const wantRecordings = runScope === 'all' || runScope === 'sessions'
    const hasBoards = control.config.boards.length > 0
      || (control.config.discoverFromWeb === true && (control.config.searchTerms?.length ?? 0) > 0)
    const modeNow = getCurrentMode()
    if (!manual && modeNow === 'off') return { paused: true }
    if (manual && runScope === 'sessions' && modeNow === 'off') return { paused: true }
    if (manual && runScope === 'boards' && !hasBoards) return { paused: true, results: [] }
    if (manual && runScope === 'all' && modeNow === 'off' && !hasBoards) return { paused: true }
    const now = Date.now()
    const boardNextRunMs = Date.parse(control.watch.nextRun ?? '')
    const boardDue = !Number.isFinite(boardNextRunMs) || boardNextRunMs <= now
    const wakeAtMs = getWakeAt()
    const wakeDue = wakeAtMs != null && wakeAtMs <= now
    if (!manual && !boardDue && !wakeDue) return { due: false }
    const pass = await exclusive(async () => {
      if (isClosed() || getRun()) return { running: getRun() !== null }
      const core = await store.summary()
      const ctrl = getControl()
      const boardsNow = ctrl.config.boards.length > 0
        || (ctrl.config.discoverFromWeb === true && (ctrl.config.searchTerms?.length ?? 0) > 0)
      if (!manual && core.mode === 'off') return { paused: true }
      if (manual && runScope === 'sessions' && core.mode === 'off') return { paused: true }
      if (manual && runScope === 'boards' && !boardsNow) return { paused: true, results: [] }
      if (manual && runScope === 'all' && core.mode === 'off' && !boardsNow) return { paused: true }
      const nowExclusive = Date.now()
      const ctrlBoardNextMs = Date.parse(ctrl.watch.nextRun ?? '')
      const boardDueNow = manual || !Number.isFinite(ctrlBoardNextMs) || ctrlBoardNextMs <= nowExclusive
      const wakeAtExclusive = getWakeAt()
      const wakeDueNow = wakeAtExclusive != null && wakeAtExclusive <= nowExclusive
      if (!manual && !boardDueNow && !wakeDueNow) return { due: false }
      const job = { abort: new AbortController(), revision: getRevision(), startedAt: Date.now(), scope: runScope }
      setRun(job)
      if (wantSessions) setWakeAt(null)
      return { core, job, boardDue: boardDueNow, current: structuredClone(ctrl), pending: new Map(pendingTurns) }
    })
    if (!pass.job) return pass
    const { core, job, boardDue: boardDueNow, current, pending } = pass
    const signal = job.abort.signal
    const runSessionScan = wantSessions && core.mode !== 'off'
    const runBoardScan = wantBoards && (manual
      ? (core.mode === 'search' || current.config.boards.length > 0 || (current.config.discoverFromWeb === true && (current.config.searchTerms?.length ?? 0) > 0))
      : (core.mode === 'search' && boardDueNow))
    const runRecordingScan = wantRecordings && core.mode !== 'off'
    try {
      const allowExplicitDistill = manual && explicitManual === true && runScope === 'sessions'
      const [session, board, recordings] = await Promise.allSettled([
        runSessionScan ? scanSessions(core, current, signal, pending, { explicitManual: allowExplicitDistill }) : { proposals: [], cursors: {}, results: [], finished: [], backlog: false },
        runBoardScan ? scanBoards(current.config, signal, core) : { opportunities: [], results: [] },
        runRecordingScan ? scanRecordings(core, current, signal, { explicitManual: allowExplicitDistill }) : { additions: [], work: [], results: [] },
      ])
      if (isClosed() || signal.aborted || getRevision() !== job.revision) return { cancelled: true }
      return await exclusive(async () => {
        if (isClosed() || signal.aborted || getRevision() !== job.revision) return { cancelled: true }
        if (runSessionScan && session.status === 'fulfilled') await consumeEvidence(session.value.proposals, core.preferences.allowReflections)
        const recorded = runRecordingScan ? recordings.value : null
        for (const row of recorded?.work ?? []) {
          if (row.proposals) await consumeEvidence(row.proposals, core.preferences.allowReflections)
        }
        let newRecordings = []
        let freshResults = []
        let newJobsCount = 0
        let boardConfigFresh = true
        const loc = activeLocale()
        let snapshotResumeText = ''
        let snapshotBasisResume = null
        let snapshotCurrentModel = ''
        if (runBoardScan && board.status === 'fulfilled' && (board.value.opportunities?.length ?? 0) > 0) {
          const primaryResume = core ? resumeFor(core.resumes, undefined, core.defaultMasterTrackId) : null
          snapshotBasisResume = primaryResume
          snapshotResumeText = primaryResume
            ? (await store.exportResume(primaryResume.id).catch(() => '')).slice(0, 4500)
            : ''
          snapshotCurrentModel = (typeof current.config.model === 'string' && current.config.model.trim())
            || (typeof current.config.tabModel === 'string' && current.config.tabModel.trim())
            || (await defaultModelRoute().catch(() => ''))
        }
        await commit(next => {
          if (runSessionScan && session.status === 'fulfilled') Object.assign(next.cursors, session.value.cursors)
          if (runBoardScan && board.status === 'fulfilled') {
            boardConfigFresh = !board.value.patrolConfigKey || board.value.patrolConfigKey === boardPatrolConfigKey(next.config, next.intent)
            if (boardConfigFresh) {
              next.watch.queryRotation = ((Number(next.watch.queryRotation) || 0) + 4) % 1000
              next.config.boards = [...new Map([...next.config.boards, ...(board.value.discovered ?? [])]
                .map(source => [boardSourceId(source), source])).values()].slice(0, MAX_SOURCES)
              const merged = mergeBoards(next, board.value)
              newJobsCount = merged.newCount
              if (merged.matchInvalidated) triage.resetCooldown()
              if ((board.value.opportunities?.length ?? 0) > 0) {
                const activeBoardSet = new Set(next.config.boards.map(boardSourceId))
                const activeOpps = next.opportunities.filter(o => o && !o.closedAt && (o.provider === 'manual' || o.oneOff === true || activeBoardSet.has(o.sourceId)))
                const grantedEvidence = (core.evidence ?? []).filter(item => !isEvidenceGranted || isEvidenceGranted(core, item))
                const patrolProfile = buildPatrolSearchProfile({
                  resumeText: snapshotResumeText,
                  intent: next.intent ?? next.config.intent ?? null,
                  goal: next.config.goal,
                  searchTerms: next.config.searchTerms,
                  targetCities: next.config.targetCities,
                  evidence: grantedEvidence,
                  feedback: next.jobFeedback ?? {},
                })
                const enriched = enrichMarketOpportunities({
                  opportunities: activeOpps,
                  cachedMatches: next.jobMatches ?? {},
                  feedbackMap: next.jobFeedback ?? {},
                  searchTerms: next.config.searchTerms,
                  patrolProfile,
                  locale: loc,
                  currentModel: snapshotCurrentModel,
                })
                const shareableEvidence = grantedEvidence.filter(isShareableEvidence)
                const watchResults = board.value.results ?? next.watch?.results ?? []
                const nowIso = new Date().toISOString()
                const targetSnap = analyzeMarketCorpus({
                  opportunities: enriched,
                  allRawOpportunities: next.opportunities,
                  activeBoardIds: activeBoardSet,
                  watchResults,
                  receipts: next.receipts ?? [],
                  resumeText: snapshotResumeText,
                  evidence: shareableEvidence,
                  intent: next.intent ?? next.config.intent ?? null,
                  goal: next.config.goal,
                  searchTerms: next.config.searchTerms,
                  targetCities: next.config.targetCities,
                  history: next.marketHistory ?? [],
                  scope: 'target',
                  locale: loc,
                  basisResume: snapshotBasisResume,
                })
                const allSnap = analyzeMarketCorpus({
                  opportunities: enriched,
                  allRawOpportunities: next.opportunities,
                  activeBoardIds: activeBoardSet,
                  watchResults,
                  receipts: next.receipts ?? [],
                  resumeText: snapshotResumeText,
                  evidence: shareableEvidence,
                  intent: next.intent ?? next.config.intent ?? null,
                  goal: next.config.goal,
                  searchTerms: next.config.searchTerms,
                  targetCities: next.config.targetCities,
                  history: next.marketHistory ?? [],
                  scope: 'all',
                  locale: loc,
                  basisResume: snapshotBasisResume,
                })
                let hist = recordMarketHistorySnapshot(next.marketHistory ?? [], targetSnap, nowIso)
                hist = recordMarketHistorySnapshot(hist, allSnap, nowIso)
                next.marketHistory = hist
              }
            }
          }
          if (recorded) {
            newRecordings = appendRecordings(next, recorded.additions)
            const attempted = new Map(recorded.work.map(row => [row.id, row]))
            for (const row of next.recordings ?? []) {
              const result = attempted.get(row.id)
              if (!result || row.status !== 'pending') continue
              row.lastAttemptAt = new Date().toISOString()
              if (result.proposals) row.status = 'processed'
            }
          }
          const errors = [session, board, recordings].filter(result => result.status === 'rejected').map(result => result.reason.message)
          const sessionResults = runSessionScan && session.status === 'fulfilled' ? session.value.results : []
          const boardResults = runBoardScan && board.status === 'fulfilled' && boardConfigFresh ? board.value.results : []
          const recordingResults = recorded?.results ?? []
          freshResults = [...sessionResults, ...boardResults, ...recordingResults]
          const isSessionRow = row => row?.sourceId === SESSION_SOURCE || String(row?.sourceId || '').startsWith(RECORDING_PREFIX)
          const prevResults = Array.isArray(next.watch?.results) ? next.watch.results : []
          const preserveBoardRows = !boardConfigFresh || (runScope === 'all' && !runBoardScan && core.mode === 'search')
          const mergedResults = runScope === 'boards'
            ? (!runBoardScan || !boardConfigFresh ? prevResults : [...prevResults.filter(isSessionRow), ...boardResults])
            : runScope === 'sessions'
              ? [...sessionResults, ...recordingResults, ...prevResults.filter(row => !isSessionRow(row))]
              : (preserveBoardRows ? [...sessionResults, ...recordingResults, ...prevResults.filter(row => !isSessionRow(row))] : freshResults)
          const boardScannedOk = runBoardScan && board.status === 'fulfilled' && boardConfigFresh
          const hasRecordingBacklog = Boolean(
            recorded?.work.length
            && (next.recordings ?? []).some(row => row.kind === 'work' && row.status === 'pending' && !row.lastAttemptAt
              && recordingSources.has(row.sourceId) && recordingGrant(core, row.sourceId)),
          )
          const hasSessionBacklog = (runSessionScan && session.status === 'fulfilled' && Boolean(session.value?.backlog)) || hasRecordingBacklog
          const advanceBoardSchedule = runScope === 'all' && (manual || boardDueNow)
          const nextRunValue = core.mode === 'off'
            ? null
            : advanceBoardSchedule
              ? new Date(Date.now() + next.config.intervalMinutes * MINUTE).toISOString()
              : (next.watch?.nextRun ?? new Date(Date.now() + next.config.intervalMinutes * MINUTE).toISOString())
          const finishedSet = runSessionScan && session.status === 'fulfilled'
            ? (session.value?.finished ?? new Set())
            : new Set()
          const nextPendingSessionIds = core.mode === 'off'
            ? []
            : wantSessions
              ? [...pending.keys()].filter(id => !finishedSet.has(id)).slice(0, 512)
              : (Array.isArray(next.watch?.pendingSessionIds) ? next.watch.pendingSessionIds : [])
          const prevLastBoardRun = next.watch?.lastBoardRun !== undefined
            ? next.watch.lastBoardRun
            : (next.watch?.lastRun ?? null)
          const nextSessionWakeIso = core.mode === 'off'
            ? null
            : wantSessions
              ? (hasSessionBacklog ? new Date(Date.now() + MINUTE).toISOString() : null)
              : (next.watch?.sessionNextRun ?? null)
          next.watch = {
            lastRun: new Date(job.startedAt).toISOString(),
            lastBoardRun: boardScannedOk ? new Date(job.startedAt).toISOString() : prevLastBoardRun,
            nextRun: nextRunValue,
            sessionNextRun: nextSessionWakeIso,
            pendingSessionIds: nextPendingSessionIds,
            lastError: errors.join(' / ') || null,
            results: mergedResults,
            queryRotation: Number(next.watch?.queryRotation) || 0,
          }
        })
        if (runSessionScan) {
          for (const id of session.value?.finished ?? []) {
            if (pendingTurns.get(id) === pending.get(id)) pendingTurns.delete(id)
          }
          if (session.status === 'fulfilled' && session.value?.backlog) {
            setWakeAt(Math.min(getWakeAt() ?? Infinity, Date.now() + MINUTE))
          }
        }
        const postCommitControl = getControl()
        if (recorded?.work.length &&
          (postCommitControl.recordings ?? []).some(row => row.kind === 'work' && row.status === 'pending' && !row.lastAttemptAt
            && recordingSources.has(row.sourceId) && recordingGrant(core, row.sourceId))) {
          setWakeAt(Math.min(getWakeAt() ?? Infinity, Date.now() + MINUTE))
        }
        for (const row of newRecordings) publish('recording.received', { sourceId: row.sourceId, recordingId: row.id, kind: row.kind })
        publish('watch.finished', {
          scope: runScope,
          evidenceCount: (runSessionScan ? (session.value?.proposals.length ?? 0) : 0)
            + (recorded?.work.reduce((count, row) => count + (row.proposals?.length ?? 0), 0) ?? 0),
        })
        let insightStatus = null
        if (runBoardScan && board.status === 'fulfilled' && boardConfigFresh) {
          const hasExistingInsight = Boolean(postCommitControl.marketInsights?.target?.generatedAt)
          const boardsPatrolOn = core.mode === 'search' && (postCommitControl.config.boards?.length ?? 0) > 0
          if (!boardsPatrolOn || postCommitControl.config.sendToModel !== true) {
            insightStatus = 'disabled'
          } else {
            const loc = activeLocale()
            if ((board.value.opportunities?.length ?? 0) > 0) {
              const cooldownOk = Date.now() - getLastAutoInsightAttemptAt() >= 30 * MINUTE
              const resolvedModel = postCommitControl.config.model || await defaultModelRoute().catch(() => '')
              const hasProvider = Boolean(resolvedModel && ctx.llm
                && ctx.llm.listProviders().some(item => item.id === modelRoute(resolvedModel).provider))
              let willRefresh = false
              if (!getMarketInsightRun() && cooldownOk && hasProvider) {
                const { activeBoards, resumeText, basisResume, visibleJobs } = await buildMarketSnapshotContext(core, loc)
                const shareableEvidence = (core.evidence ?? [])
                  .filter(item => isShareableEvidence(item) && (!isEvidenceGranted || isEvidenceGranted(core, item)))
                const targetCheckAnalysis = analyzeMarketCorpus({
                  opportunities: visibleJobs,
                  allRawOpportunities: postCommitControl.opportunities,
                  activeBoardIds: activeBoards,
                  resumeText,
                  evidence: shareableEvidence,
                  intent: postCommitControl.intent ?? postCommitControl.config.intent ?? null,
                  goal: postCommitControl.config.goal,
                  searchTerms: postCommitControl.config.searchTerms,
                  targetCities: postCommitControl.config.targetCities,
                  history: postCommitControl.marketHistory ?? [],
                  scope: 'target',
                  locale: loc,
                  basisResume,
                })
                willRefresh = targetCheckAnalysis.activeCount > 0 && shouldAutoRefreshMarketInsight({
                  existingReport: postCommitControl.marketInsights?.target ?? null,
                  analysis: targetCheckAnalysis,
                  sendToModel: true,
                  mode: core.mode,
                  boardsOn: boardsPatrolOn,
                }).should
              }
              if (willRefresh) {
                insightStatus = 'updating'
                void generateMarketInsight({ scope: 'target', force: false, auto: true, locale: loc }).catch(() => {})
              } else {
                insightStatus = hasExistingInsight ? 'reused' : 'skipped'
              }
            } else {
              insightStatus = hasExistingInsight ? 'reused' : 'skipped'
            }
          }
        }
        return {
          ...getControl().watch,
          scope: runScope,
          results: freshResults,
          ...(runBoardScan && board.status === 'fulfilled' ? { newJobsCount, insightStatus } : {}),
        }
      })
    } catch (error) {
      if (isClosed() || signal.aborted || getRevision() !== job.revision) return { cancelled: true }
      await exclusive(() => commit(next => {
        next.watch.nextRun = getCurrentMode() === 'off'
          ? null
          : ((runScope === 'all' && (manual || boardDueNow)) || !next.watch.nextRun)
            ? new Date(Date.now() + next.config.intervalMinutes * MINUTE).toISOString()
            : next.watch.nextRun
        next.watch.lastError = error.message
      }))
      return { error: error.message }
    } finally {
      if (getRun() === job) setRun(null)
    }
  }

  async function ingest(event) {
    if (!event || !SOURCES.has(event.sourceId) || event.sourceId === SESSION_SOURCE) {
      throw new Error('请选择已授权的来源。DSH 会话由后台检查读取。')
    }
    if (!canIngest(await store.summary(), event.sourceId, event.projectId)) throw new Error('此来源或范围尚未授权。')
    const result = await store.ingestEvents([event])
    if (result.accepted) publish('evidence.proposed', { eventId: event.id, count: result.evidence.length })
    return result
  }

  return {
    recordingGrant,
    recordingSummary,
    setRecordingSource,
    registerTranscriptSource,
    loadRecording,
    tick,
    ingest,
  }
}

/**
 * Enriches active opportunities with resolved cached/heuristic match (`zone`, `tier`, `score`, `rubric`)
 * and user keyword hits so background watch snapshots match foreground `host.mjs` cohorts identically.
 */
export function enrichMarketOpportunities({
  opportunities = [],
  cachedMatches = {},
  feedbackMap = {},
  searchTerms = [],
  patrolProfile = null,
  locale = 'zh',
  currentModel = '',
} = {}) {
  const terms = (Array.isArray(searchTerms) ? searchTerms : [])
    .map(raw => ({ raw: String(raw || '').trim(), lower: String(raw || '').trim().toLowerCase() }))
    .filter(entry => entry.lower)
  const matchTerms = job => {
    const hay = `${job.title || ''} ${job.location || ''} ${String(job.jd || '').slice(0, 1200)}`.toLowerCase()
    return terms.filter(term => hay.includes(term.lower)).map(term => term.raw)
  }
  return (Array.isArray(opportunities) ? opportunities : []).map(job => {
    const cached = cachedMatches?.[job.id]
    const resolved = resolveCachedJobMatch(cached, job, patrolProfile, locale, { currentModel })
    return {
      ...job,
      matches: matchTerms(job),
      match: { ...resolved.match, zone: resolved.zone },
      feedback: feedbackMap?.[job.id] ?? null,
    }
  })
}

/** Groups opportunity-scoped rows by `opportunityId`. */
export function indexByOpportunity(rows = []) {
  const map = new Map()
  for (const row of rows ?? []) {
    if (!row?.opportunityId) continue
    const bucket = map.get(row.opportunityId)
    if (bucket) bucket.push(row)
    else map.set(row.opportunityId, [row])
  }
  return map
}

const DOMESTIC_STALE_MS = 14 * 24 * 60 * 60 * 1000

/** Merges harvested board snapshots into `next.opportunities` while decoupling observation retention from active profile intent. */
export function mergeBoards(next, board) {
  const linked = new Set((next.receipts ?? []).map(row => row.opportunityId))
  const isProtectedOpportunity = job => Boolean(job) && (
    job.provider === 'manual'
    || job.oneOff === true
    || linked.has(job.id)
    || Boolean(next.jobFeedback?.[job.id])
    || hasUserJobNote(next.jobNotes?.[job.id])
    || (next.jobMatches?.[job.id]?.mode === 'llm'
      && next.jobMatches[job.id]?.tier !== 'skip'
      && next.jobMatches[job.id]?.rubric?.D !== 0)
  )
  const existingIds = new Set((next.opportunities ?? []).map(job => job?.id).filter(Boolean))
  // Keep all structurally valid scraped observations so later intent/city changes never lose past board jobs.
  const admittedIncoming = (board.opportunities ?? []).filter(job => Boolean(job?.id))

  const existingOpenIds = new Set(
    (next.opportunities ?? []).filter(job => job && !job.closedAt).map(job => job.id),
  )
  let newCount = 0
  for (const job of admittedIncoming) {
    if (job?.id && !existingOpenIds.has(job.id)) {
      existingOpenIds.add(job.id)
      newCount += 1
    }
  }
  const existingSourceIds = new Set((next.opportunities ?? []).map(job => job?.sourceId).filter(Boolean))
  const okSources = new Set((board.results ?? []).filter(row => row.status === 'ok').map(row => row.sourceId))
  const incomingCountBySource = new Map()
  for (const job of admittedIncoming) {
    if (job?.sourceId) incomingCountBySource.set(job.sourceId, (incomingCountBySource.get(job.sourceId) || 0) + 1)
  }
  const okSourceHasRows = new Set(
    (board.results ?? [])
      .filter(row => row?.sourceId && row.status === 'ok' && ((row.count ?? 0) > 0 || (incomingCountBySource.get(row.sourceId) || 0) > 0))
      .map(row => row.sourceId),
  )
  const closureProbes = board.closureProbes && typeof board.closureProbes === 'object' ? board.closureProbes : null
  const initialSeedSources = new Set([...okSources].filter(sid => !existingSourceIds.has(sid)))
  const seen = new Map(admittedIncoming.map(job => {
    const isInitial = Boolean(job?.id && !existingIds.has(job.id) && job.sourceId && initialSeedSources.has(job.sourceId))
    return [job.id, isInitial ? { ...job, initialSeed: true } : job]
  }))
  // Domestic adapters return keyword/page samples. An omitted job may still be open until stale TTL expires.
  const complete = new Set((board.results ?? []).filter(row => row.status === 'ok' && !row.rejected
    && row.complete !== false && (!CN_PROVIDERS.has(row.sourceId.split(':')[0]) || row.complete === true))
    .map(row => row.sourceId))
  const now = new Date().toISOString()
  const nowMs = Date.parse(now)
  let jdChanged = false
  let matchInvalidated = false
  for (const job of next.opportunities) {
    const current = seen.get(job.id)
    if (current) {
      const listedSalary = mergeListedSalary(job.listedSalary, current.listedSalary)
      const publishedAt = normalizePublishedAt(current.publishedAt) || normalizePublishedAt(job.publishedAt)
      const merged = {
        ...current,
        ...(job.initialSeed ? { initialSeed: true } : {}),
        ...(listedSalary ? { listedSalary } : {}),
        jd: current.jd?.trim() ? current.jd : (job.jd || ''),
        firstSeenAt: job.firstSeenAt,
        ...(publishedAt ? { publishedAt } : {}),
      }
      if (!listedSalary) delete merged.listedSalary
      if (!publishedAt) delete merged.publishedAt
      if (!current.oneOff) delete merged.oneOff
      const currentTrim = (current.jd || '').trim()
      const jobTrim = (job.jd || '').trim()
      const sameAsPreviewSummary = Boolean(currentTrim && currentTrim === jobTrim)
      if (current.jdPreview && !job.jdPreview && jobTrim && (!currentTrim
        || (!job.jdPreviewHash && !sameAsPreviewSummary)
        || (job.jdPreviewHash && job.jdPreviewHash === createHash('sha256').update(current.jd).digest('hex')))) {
        merged.jd = job.jd
        if (job.jdPreviewHash) merged.jdPreviewHash = job.jdPreviewHash
        delete merged.jdPreview
      }
      if ((merged.jd || '') !== (job.jd || '') || Boolean(merged.jdPreview) !== Boolean(job.jdPreview)) {
        jdChanged = true
        if (invalidateOpportunityEvaluations(next, job.id)) matchInvalidated = true
      }
      seen.set(job.id, merged)
    } else if (closureProbes?.[job.id] === 'open') {
      const refreshed = { ...job, verifiedAt: now }
      delete refreshed.closedAt
      delete refreshed.closureVerified
      seen.set(job.id, refreshed)
    } else if (closureProbes?.[job.id] === 'closed' && job.provider !== 'manual' && job.oneOff !== true) {
      seen.set(job.id, { ...job, closedAt: job.closedAt ?? now, closureVerified: true })
    } else if (complete.has(job.sourceId)) {
      seen.set(job.id, { ...job, closedAt: job.closedAt ?? now })
    } else if (!job.closedAt && CN_PROVIDERS.has(String(job.sourceId || '').split(':')[0]) && okSourceHasRows.has(job.sourceId) && !isProtectedOpportunity(job) && !(closureProbes && canProbeDomesticClosure(job))) {
      const lastSeenMs = Date.parse(job.verifiedAt || job.firstSeenAt || '')
      const expired = Number.isFinite(lastSeenMs) && (nowMs - lastSeenMs) >= DOMESTIC_STALE_MS
      seen.set(job.id, expired ? { ...job, closedAt: now } : job)
    } else {
      seen.set(job.id, job)
    }
  }
  const terms = next.config.searchTerms.map(term => term.toLowerCase())
  const score = job => Number(isProtectedOpportunity(job)) * 1000
    + Number(!job.closedAt) * 100 + terms.filter(term => `${job.title} ${job.location}`.toLowerCase().includes(term)).length
  const MAX_RETAINED_OPPORTUNITIES = 5000
  const ranked = [...seen.values()].sort((a, b) =>
    score(b) - score(a) || (b.verifiedAt ?? '').localeCompare(a.verifiedAt ?? ''),
  )
  const retained = []
  for (const job of ranked) {
    if (retained.length < MAX_RETAINED_OPPORTUNITIES || isProtectedOpportunity(job)) retained.push(job)
  }
  next.opportunities = retained
  if (next.jobNotes) {
    const protectedNoteIds = new Set(retained.map(o => o.id))
    next.jobNotes = pruneJobNotes(next.jobNotes, protectedNoteIds)
  }
  return { newCount, jdChanged, matchInvalidated }
}

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  applyChatJobFacts,
  buildCompView,
  computeAskableForJobs,
  deleteJobNote,
  estimateAnnualCash,
  estimateAnnualCashFromJd,
  extractGroundedNumbers,
  hasUserJobNote,
  isRumorText,
  parseManualCompText,
  pruneJobNotes,
  recordAskedSlots,
  resolvePendingSuggestion,
  undoJobNote,
  updateManualJobNote,
  validateParsedComp,
  verifyTextNumbersInSaid,
} from '../src/job-notes.mjs'
import { createHostInspector } from '../src/host-inspector.mjs'
import { mergeBoards } from '../src/host-watch.mjs'
import { observedInputs } from '../src/watch.mjs'
import { registerWorkbenchDshTools } from '../src/dsh-workbench-tools.mjs'

test('job-notes number grounding rejects ungrounded numbers & false unit scaling', () => {
  const said = '35 到 40k，15 薪，股票还没细说'
  const grounded = extractGroundedNumbers(said)
  assert.equal(grounded.has(35000), true)
  assert.equal(grounded.has(40000), true)
  assert.equal(grounded.has(15), true)

  assert.equal(verifyTextNumbersInSaid('35–40k×15，股票未细说', said), true)
  assert.equal(verifyTextNumbersInSaid('35000–40000×15', said), true)
  assert.equal(verifyTextNumbersInSaid('45k×15', said), false, '45k was never said')
  assert.equal(verifyTextNumbersInSaid('35万×15', said), false, '35万 (350000) was not grounded by 35k')
  assert.equal(verifyTextNumbersInSaid('15k', '15 薪'), false, '15 薪 must NOT ground 15k (15000)')
  assert.equal(verifyTextNumbersInSaid('还没谈薪', '暂时没具体聊过'), true, 'Text without numbers passes when said is non-empty')
  assert.equal(verifyTextNumbersInSaid('35k', ''), false, 'Empty said fails grounding')

  assert.deepEqual(
    validateParsedComp({ currency: 'CNY', monthlyMin: 35000, monthlyMax: 40000, months: 15 }, said),
    { currency: 'CNY', monthlyMin: 35000, monthlyMax: 40000, months: 15 },
  )
  assert.equal(
    validateParsedComp({ currency: 'CNY', monthlyMin: 35000, monthlyMax: 40000, months: 15, annualMin: 525000 }, said),
    null,
    'Ungrounded pre-multiplied annualMin must drop parsed object rather than trusting guesses',
  )
})

test('estimateAnnualCash computes strict pure-cash monthly * months with native currency only', () => {
  assert.equal(
    estimateAnnualCash({ currency: 'CNY', monthlyMin: 35000, monthlyMax: 40000, months: 15 }, 'zh'),
    '52.5–60 万/年现金',
  )
  assert.equal(
    estimateAnnualCash({ currency: 'CNY', monthlyMin: 35000, monthlyMax: 40000, months: 15 }, 'en'),
    '¥525k–600k/yr cash',
  )
  assert.equal(
    estimateAnnualCash({ currency: 'USD', monthlyMin: 12000, monthlyMax: 12000, months: 12 }, 'zh'),
    '$144k/年现金',
  )
  assert.equal(estimateAnnualCashFromJd('30-50K·15薪', 'zh'), '45–75 万/年现金')
  assert.equal(estimateAnnualCashFromJd('30-50K', 'zh'), '', 'Must never assume months when JD omits N薪')
  assert.deepEqual(parseManualCompText('42k×15'), {
    currency: 'CNY',
    monthlyMin: 42000,
    monthlyMax: 42000,
    months: 15,
  })
})

test('applyChatJobFacts, manual protection, pendingSuggestions, undo, and rumor styling', () => {
  let map = {}
  const chat1 = applyChatJobFacts(map, 'j1', [
    {
      slot: 'comp',
      text: '35–40k×15，股票未细说',
      said: '说了，35 到 40k，15 薪，股票没细说',
      parsed: { currency: 'CNY', monthlyMin: 35000, monthlyMax: 40000, months: 15 },
    },
    {
      slot: 'schedule',
      text: '听说：大小周，oncall 较重',
      said: '听说那边大小周，oncall 比较重',
    },
    {
      slot: 'comp',
      text: '50k×16',
      said: '只说过 35k',
    },
  ], '2026-12-03T10:00:00Z')
  map = chat1.nextMap
  assert.equal(chat1.applied.length, 2)
  assert.equal(chat1.rejected.length, 1)
  assert.equal(chat1.rejected[0].reason, 'ungrounded_number')
  assert.equal(map.j1.slots.comp.source, 'chat')
  assert.equal(isRumorText(map.j1.slots.schedule.text), true)

  // Manual edit sets source='manual' and body stays manual-only
  const man1 = updateManualJobNote(map, 'j1', {
    slot: 'comp',
    text: '42k×15 + 签字费 5w',
    body: '团队核心成员刚稳住',
  }, '2026-12-03T10:05:00Z')
  map = man1.nextMap
  assert.equal(map.j1.slots.comp.source, 'manual')
  assert.equal(map.j1.slots.comp.parsed.monthlyMin, 42000)
  assert.equal(map.j1.body, '团队核心成员刚稳住')

  // Subsequent chat mention MUST NOT overwrite manual slot; creates pendingSuggestion instead
  const chat2 = applyChatJobFacts(map, 'j1', [
    { slot: 'comp', text: '40k×15', said: '好像又说是 40k，15 薪', parsed: { currency: 'CNY', monthlyMin: 40000, months: 15 } },
  ], '2026-12-03T10:10:00Z')
  map = chat2.nextMap
  assert.equal(chat2.applied.length, 0)
  assert.equal(chat2.pendingConfirmations.length, 1)
  assert.equal(map.j1.slots.comp.text, '42k×15 + 签字费 5w')
  assert.equal(map.j1.pendingSuggestions.comp.text, '40k×15')

  // Accept suggestion -> replaces and converts to manual, undoable
  const acc = resolvePendingSuggestion(map, 'j1', 'comp', true, '2026-12-03T10:11:00Z')
  map = acc.nextMap
  assert.equal(map.j1.slots.comp.text, '40k×15')
  assert.equal(map.j1.pendingSuggestions.comp, undefined)

  // Undo restores manual edit, then another undo restores chat edit, then undo removes
  const u1 = undoJobNote(map, 'j1', {}, '2026-12-03T10:12:00Z')
  map = u1.nextMap
  assert.equal(u1.undone, true)
  assert.equal(map.j1.slots.comp.text, '42k×15 + 签字费 5w')

  map = deleteJobNote(map, 'j1')
  assert.equal(map.j1, undefined)
})

test('computeAskableForJobs enforces stage gating and unknown/askedAt cooldowns', () => {
  const now = Date.parse('2026-12-03T12:00:00Z')
  const discoveredOnly = [
    { id: 'j1', stage: 'discovered', location: '上海', salaryHint: '' },
    { id: 'j2', stage: 'discovered', location: '北京', salaryHint: '' },
  ]
  const resDisc = computeAskableForJobs(discoveredOnly, {}, { nowMs: now })
  assert.equal(resDisc.preInterviewSalaryHint, true)
  assert.deepEqual(resDisc.askableByJobId.j1, ['place'], 'Discovered jobs ask place diff but NOT comp')

  const mixed = [
    { id: 'j1', stage: 'interview_confirmed', location: '杭州', salaryHint: '' },
    { id: 'j2', stage: 'discovered', location: '杭州', salaryHint: '30-50K·15薪' },
  ]
  const resMixed = computeAskableForJobs(mixed, {}, { nowMs: now, criteria: '加班作息与汇报团队' })
  assert.equal(resMixed.preInterviewSalaryHint, false)
  assert.deepEqual(resMixed.askableByJobId.j1, ['comp', 'schedule', 'team'])
  assert.deepEqual(resMixed.askableByJobId.j2, ['schedule', 'team'])

  // Stamping askedAt suppresses for 7d
  const askedMap = recordAskedSlots({}, { j1: ['comp'] }, '2026-12-02T12:00:00Z')
  assert.deepEqual(computeAskableForJobs(mixed, askedMap, { nowMs: now }).askableByJobId.j1, [])
  assert.deepEqual(
    computeAskableForJobs(mixed, askedMap, { nowMs: Date.parse('2026-12-10T12:00:00Z') }).askableByJobId.j1,
    ['comp'],
  )

  // status='unknown' suppresses for 14d
  const unkMap = applyChatJobFacts({}, 'j1', [
    { slot: 'comp', text: '还没谈', said: '还没问 HR', status: 'unknown' },
  ], '2026-12-01T12:00:00Z').nextMap
  assert.deepEqual(computeAskableForJobs(mixed, unkMap, { nowMs: now }).askableByJobId.j1, [])
  assert.deepEqual(
    computeAskableForJobs(mixed, unkMap, { nowMs: Date.parse('2026-12-16T12:00:00Z') }).askableByJobId.j1,
    ['comp'],
  )
})

test('patrol mergeWatchOpportunities preserves control.jobNotes and prunes orphaned notes', () => {
  const control = {
    config: { boards: [{ provider: 'greenhouse', slug: 'acme' }], searchTerms: ['infra'] },
    opportunities: [
      { id: 'opp-1', sourceId: 'greenhouse:acme', company: 'Acme', title: 'Infra', jd: 'Old JD', firstSeenAt: '2026-11-01T00:00:00Z' },
    ],
    jobNotes: {
      'opp-1': { slots: { comp: { text: '35k×15', source: 'chat', at: '2026-12-01T00:00:00Z', said: '35k 15薪' } }, body: 'Keep this', log: [], askedAt: {}, pendingSuggestions: {} },
    },
    receipts: [],
    jobFeedback: {},
    jobMatches: {},
  }
  const incoming = [
    { id: 'opp-1', sourceId: 'greenhouse:acme', company: 'Acme', title: 'Infra', jd: 'Fresh JD after patrol', firstSeenAt: '2026-11-01T00:00:00Z', verifiedAt: '2026-12-03T00:00:00Z' },
  ]
  mergeBoards(control, {
    opportunities: incoming,
    results: [{ sourceId: 'greenhouse:acme', status: 'ok', complete: true }],
  })
  assert.equal(control.opportunities[0].jd, 'Fresh JD after patrol')
  assert.equal(control.jobNotes['opp-1'].slots.comp.text, '35k×15')
  assert.equal(control.jobNotes['opp-1'].body, 'Keep this')

  const pruned = pruneJobNotes(control.jobNotes, new Set(['other']))
  assert.equal(pruned['opp-1'], undefined)
})

test('inspector + DSH tools roundtrip career_broker_note_job_fact & privacy non-leak check', async () => {
  const control = {
    config: { sendToModel: true },
    opportunities: [
      { id: 'job-a', company: '字节跳动', title: '资源调度工程师', location: '杭州', jd: '负责千卡调度。\n杭州余杭。' },
      { id: 'job-b', company: '腾讯', title: '推理 SRE', location: '深圳', jd: '负责大模型推理部署，30-50K·15薪。' },
    ],
    receipts: [
      { id: 'r1', opportunityId: 'job-a', type: 'interview_confirmed', round: '一面', evidence: '一面通知邮件', occurredAt: '2026-12-01T10:00:00Z', startsAt: '2026-12-04T10:00:00Z', endsAt: '2026-12-04T11:00:00Z', source: 'manual', confirmed: true },
    ],
    jobFeedback: {},
    jobMatches: {},
    jobNotes: {},
  }
  const inspector = createHostInspector({
    store: { summary: async () => ({ resumes: [], defaultMasterTrackId: '' }) },
    getControl: () => control,
    exclusive: fn => fn(),
    commitControl: async fn => fn(control),
    publish: () => {},
  })

  const registered = new Map()
  let gateAllowed = true
  const dispose = registerWorkbenchDshTools({
    ctx: {},
    optionalService: name => (name === 'tools' ? { register: t => { registered.set(t.name, t); return () => {} } } : null),
    getControl: () => control,
    isSendToModelAllowed: () => gateAllowed,
    getGateEpoch: () => 1,
    store: { summary: async () => ({ resumes: [], evidence: [], defaultMasterTrackId: '' }) },
    inspector,
    getLocale: () => 'zh',
  })

  try {
    const compareTool = registered.get('career_broker_compare_jobs')
    const cmpJson = JSON.parse(await compareTool.execute({ jobIds: ['job-a', 'job-b'], criteria: '方向 · 薪资' }))
    assert.deepEqual(cmpJson.summary[0].askable, ['comp', 'place'])
    assert.equal(cmpJson.summary[1].comp.jd, '30-50K·15薪')
    assert.equal(cmpJson.summary[1].comp.jdAnnualCash, '45–75 万/年现金')
    assert.equal(cmpJson.summary[1].comp.mineAnnualCash, undefined)
    assert.equal(control.jobNotes['job-a']?.askedAt?.comp, undefined, 'Comparing must not prematurely stamp askedAt cooldown before a question is confirmed')

    // Running compare_jobs twice consecutively across multi-slot jobs keeps askable intact
    const cmpSecond = JSON.parse(await compareTool.execute({ jobIds: ['job-a', 'job-b'], criteria: '方向 · 薪资' }))
    assert.deepEqual(cmpSecond.summary[0].askable, ['comp', 'place'])

    // Direct recordComparisonAsked still writes 7d cooldown cleanly without creating a user note shell
    assert.equal(await inspector.recordComparisonAsked({ 'job-a': ['comp'] }), true)
    assert.ok(control.jobNotes['job-a'].askedAt.comp, 'Explicit recordComparisonAsked stamps askedAt cooldown')
    assert.equal(hasUserJobNote(control.jobNotes['job-a']), false, 'askedAt-only shell is NOT a user note')

    const noteTool = registered.get('career_broker_note_job_fact')
    const noteRaw = await noteTool.execute({
      jobId: 'job-a',
      facts: [{
        slot: 'comp',
        text: '35–40k×15，股票未细说',
        said: '35 到 40k，15 薪，股票没细说',
        parsed: { currency: 'CNY', monthlyMin: 35000, monthlyMax: 40000, months: 15 },
      }],
    })
    const meta = noteTool.output.presentationMeta({ jobId: 'job-a' }, noteRaw)
    assert.deepEqual({
      niumaWorkbench: meta.niumaWorkbench,
      intent: meta.intent,
      action: meta.action,
      jobId: meta.jobId,
      count: meta.count,
    }, {
      niumaWorkbench: true,
      intent: 'jobs',
      action: 'job-note',
      jobId: 'job-a',
      count: 1,
    })

    const snap = inspector.buildJobsSnapshot('zh', ['job-a', 'job-b'])
    assert.equal(snap.items[0].comp.mine, '35–40k×15，股票未细说')
    assert.equal(snap.items[0].comp.mineCash, '52.5–60 万/年现金')

    // list_focus_jobs exposes ONLY public posting metadata, never private notes or manual comp
    const focusTool = registered.get('career_broker_list_focus_jobs')
    const focusOut = JSON.parse(await focusTool.execute({ limit: 5 }))
    assert.equal(focusOut.jobs.find(j => j.id === 'job-a').comp, undefined)
    assert.equal(focusOut.jobs.find(j => j.id === 'job-a').notes, undefined)
    assert.equal(focusOut.jobs.find(j => j.id === 'job-b').salaryHint, '30-50K·15薪')

    // Manual action + undo via inspector.handleAction
    await inspector.handleAction({ type: 'update-job-note', jobId: 'job-a', slot: 'comp', text: '42k×15' })
    assert.equal(control.jobNotes['job-a'].slots.comp.source, 'manual')
    await inspector.handleAction({ type: 'undo-job-note', jobId: 'job-a', slot: 'comp' })
    assert.equal(control.jobNotes['job-a'].slots.comp.text, '35–40k×15，股票未细说')

    // Privacy gate enforcement
    gateAllowed = false
    await assert.rejects(() => noteTool.execute({ jobId: 'job-a', facts: [{ slot: 'place', text: '上海', said: '在上海' }] }))
  } finally {
    dispose()
  }

  // Verify host.mjs never leaks jobNotes into tailor, resume optimization, intel, debrief, or draft-intake prompts
  const hostSrc = readFileSync(new URL('../src/host.mjs', import.meta.url), 'utf8')
  const refs = hostSrc.split('\n').filter(line => line.includes('jobNotes'))
  assert.equal(refs.length <= 3, true, 'host.mjs must only normalize and expose jobNotes to UI state, never feed into LLM prompt functions')
  assert.equal(typeof buildCompView(null, '').mine, 'string')
})

test('Round 1 audit regressions: askedAt-only shell, body undo, txId stale guard, session said check, and watch exclusion', async () => {
  // 1. Grok P1 #1: askedAt-only shell does NOT protect or outrank real open jobs
  const askedOnlyControl = {
    config: { boards: [{ provider: 'alibaba', slug: 'social' }], searchTerms: [] },
    opportunities: [
      { id: 'stale-alibaba', sourceId: 'alibaba:social', company: 'Alibaba', title: 'Old Role', jd: 'Old', firstSeenAt: '2026-10-01T00:00:00Z', verifiedAt: '2026-10-01T00:00:00Z' },
    ],
    jobNotes: recordAskedSlots({}, { 'stale-alibaba': ['comp'] }, '2026-12-03T10:00:00Z'),
    receipts: [],
    jobFeedback: {},
    jobMatches: {},
  }
  mergeBoards(askedOnlyControl, {
    opportunities: [{ id: 'fresh-open', sourceId: 'alibaba:social', company: 'Alibaba', title: 'Fresh Role', jd: 'New', firstSeenAt: '2026-12-03T00:00:00Z', verifiedAt: '2026-12-03T00:00:00Z' }],
    results: [{ sourceId: 'alibaba:social', status: 'ok', complete: false }],
  })
  assert.equal(askedOnlyControl.opportunities[0].id, 'fresh-open', 'fresh open job must outrank askedAt-only shell')
  assert.ok(askedOnlyControl.opportunities.find(o => o.id === 'stale-alibaba')?.closedAt, 'stale domestic job with only askedAt expires normally')

  // 2. Grok P1 #2: body edits log to undo stack and clear restores cleanly
  let m = updateManualJobNote({}, 'j1', { body: '核心业务线' }, '2026-12-03T10:00:00Z').nextMap
  assert.equal(m.j1.log.length, 1)
  assert.equal(m.j1.log[0].slot, 'body')
  const cleared = updateManualJobNote(m, 'j1', { body: '' }, '2026-12-03T10:01:00Z')
  m = cleared.nextMap
  assert.equal(m.j1.body, '')
  assert.equal(m.j1.log.length, 2)
  const undoneBody = undoJobNote(m, 'j1', { logId: cleared.logId }, '2026-12-03T10:02:00Z')
  assert.equal(undoneBody.undone, true)
  assert.equal(undoneBody.note.body, '核心业务线')

  // 3. Codex P1 #4: multi-slot txId reverts all facts atomically AND stale undo refuses to wipe later manual edit
  const batch = applyChatJobFacts({}, 'j2', [
    { slot: 'place', text: '北京', said: '在北京' },
    { slot: 'schedule', text: '双休', said: '双休' },
  ], '2026-12-03T10:00:00Z')
  const revertedAll = undoJobNote(batch.nextMap, 'j2', { txId: batch.txId }, '2026-12-03T10:01:00Z')
  assert.equal(revertedAll.undone, true)
  assert.equal(revertedAll.note, null, 'reverting 2-slot txId removes both slots')

  const editedLater = updateManualJobNote(batch.nextMap, 'j2', { slot: 'place', text: '上海' }, '2026-12-03T10:02:00Z').nextMap
  const staleUndo = undoJobNote(editedLater, 'j2', { txId: batch.txId }, '2026-12-03T10:03:00Z')
  assert.equal(staleUndo.undone, false)
  assert.equal(staleUndo.stale, true)
  assert.equal(staleUndo.note.slots.place.text, '上海', 'later manual edit MUST NOT be erased by stale chat undo')

  // Stale suggestion accept check
  const withSugg = applyChatJobFacts(editedLater, 'j2', [{ slot: 'place', text: '杭州', said: '又说杭州' }], '2026-12-03T10:04:00Z').nextMap
  const staleSugg = resolvePendingSuggestion(withSugg, 'j2', 'place', true, '2026-12-03T10:05:00Z', { expectedAt: '2026-12-03T09:00:00Z', expectedText: '广州' })
  assert.equal(staleSugg.resolved, false)
  assert.equal(staleSugg.stale, true)
  assert.equal(staleSugg.note.slots.place.text, '上海')

  // Round 2 regression: stale dismiss with mismatched expectedAt/expectedText refuses cleanly
  const staleDismiss = resolvePendingSuggestion(withSugg, 'j2', 'place', false, '2026-12-03T10:05:30Z', { expectedAt: '2026-12-03T09:00:00Z', expectedText: '广州' })
  assert.equal(staleDismiss.resolved, false)
  assert.equal(staleDismiss.stale, true)
  assert.equal(staleDismiss.note.pendingSuggestions.place.text, '杭州', 'stale dismiss must preserve unseen newer suggestion')

  // Round 2 regression: partially evicted txId refuses cleanly rather than half-reverting
  let evictedMap = batch.nextMap
  for (let i = 1; i <= 9; i += 1) {
    evictedMap = updateManualJobNote(evictedMap, 'j2', { body: `note-${i}` }, `2026-12-03T11:0${i}:00Z`).nextMap
  }
  const halfEvictedUndo = undoJobNote(evictedMap, 'j2', { txId: batch.txId }, '2026-12-03T12:00:00Z')
  assert.equal(halfEvictedUndo.undone, false)
  assert.equal(halfEvictedUndo.stale, true)
  assert.equal(halfEvictedUndo.note.slots.schedule.text, '双休', 'partially evicted batch must not half-revert')

  // 4. Codex P1 #3: session verification rejects fabricated `said` & Codex P1 #1 watch excludes career_broker_* delivery
  const sessionEvents = [
    { seq: 1, type: 'turn/start', time: 1000 },
    { seq: 2, type: 'user/message', time: 1001, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '我还没和 HR 谈薪，等二面结束再看。' }] } },
    { seq: 3, type: 'tool/call', time: 1002, data: { turn: 1, step: 1, name: 'career_broker_note_job_fact', callId: 'c-1' } },
    {
      seq: 4,
      type: 'tool/result',
      time: 1003,
      data: {
        message: {
          role: 'tool',
          toolCallId: 'c-1',
          source: { kind: 'tool', callId: 'c-1' },
          content: [{ type: 'text', text: '{"pendingConfirmations":[{"slot":"comp","text":"48k"}],"status":"已通过"}' }],
        },
      },
    },
    { seq: 5, type: 'turn/end', time: 1004 },
  ]
  const watched = observedInputs({ session: { id: 'sess-1' }, events: sessionEvents }, 0, 0, 10)
  assert.equal(watched.result[0]?.deliverySummary || '', '', 'career_broker tool result must not leak into deliverySummary')

  const sCtrl = {
    config: { sendToModel: true },
    opportunities: [{ id: 'j-sess', company: 'X', title: 'SRE', jd: 'SRE' }],
    receipts: [],
    jobFeedback: {},
    jobMatches: {},
    jobNotes: { 'j-sess': { slots: { comp: { text: '私密底价45K', source: 'manual', at: '2026-12-03T09:00:00Z' } }, body: '', log: [], askedAt: {}, pendingSuggestions: {} } },
  }
  const sInsp = createHostInspector({
    store: { summary: async () => ({ resumes: [], defaultMasterTrackId: '' }) },
    getControl: () => sCtrl,
    exclusive: fn => fn(),
    commitControl: async fn => fn(sCtrl),
    publish: () => {},
  })
  const sTools = new Map()
  const disposeSess = registerWorkbenchDshTools({
    ctx: { sessionQuery: { readSession: async id => ({ session: { id }, events: sessionEvents }) } },
    optionalService: name => (name === 'tools' ? { register: t => { sTools.set(t.name, t); return () => {} } } : null),
    getControl: () => sCtrl,
    isSendToModelAllowed: () => true,
    getGateEpoch: () => 1,
    store: { summary: async () => ({ resumes: [], evidence: [], defaultMasterTrackId: '' }) },
    inspector: sInsp,
    getLocale: () => 'zh',
  })
  try {
    const tNote = sTools.get('career_broker_note_job_fact')
    await assert.rejects(
      () => tNote.execute({ jobId: 'j-sess', facts: [{ slot: 'comp', text: '40k×15', said: 'HR confirmed 40k × 15' }] }, { agent: { id: 'sess-1' } }),
      /未经对话核实|unverified/,
    )
    assert.equal(sCtrl.jobNotes['j-sess'].slots.place, undefined, 'Fabricated quote MUST NOT persist')
    const placeRes = JSON.parse(await tNote.execute({ jobId: 'j-sess', facts: [{ slot: 'place', text: '二面后再看', said: '等二面结束再看' }] }, { agent: { id: 'sess-1' } }))
    assert.equal(placeRes.comp, undefined, 'Recording non-comp slot must NOT leak prior manual salary comp in tool return')
    assert.equal(sCtrl.jobNotes['j-sess'].slots.place.text, '二面后再看')
  } finally {
    disposeSess()
  }
})

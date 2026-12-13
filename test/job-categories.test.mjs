import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JOB_CATEGORIES, classifyJobCategoryFit, resolveJobCategory, jobCategoryContext, jobCategoryLabels, normalizeJobCategories } from '../src/job-categories.mjs'
import { emptySearchIntent, normalizeSearchIntent, applyIntentPatch } from '../src/search-intent.mjs'
import { buildPatrolSearchProfile, buildTriageSharedPayload, resolveCachedJobMatch } from '../src/job-triage.mjs'
import { buildRubricSystemPrompt } from '../src/triage-rubric.mjs'
import { computeInsightsIntentKey, computeInsightsDefinitionKey } from '../src/market-insights.mjs'
import { queryJobs } from '../src/job-query.mjs'
import { ProfileStore, mutateProfileDiskState, readProfileDiskState } from '../src/profile-store.mjs'
import { buildCuaCollectPrompt } from '../src/cua-prompt.mjs'
import { apply } from '../src/host.mjs'
import { selectFilteredTriageJobs, selectGoalCategoryJobs, selectGoalLocationJobs } from '../src/job-view-scope.mjs'
import { translate } from '../src/i18n/index.mjs'
import { createFetchHarness } from './_fetch-harness.mjs'

test('single-level taxonomy has eleven localized categories; unlisted professions belong to Other', () => {
  assert.equal(JOB_CATEGORIES.length, 11)
  assert.equal(new Set(JOB_CATEGORIES.map(c => c.id)).size, 11)
  for (const category of JOB_CATEGORIES) {
    assert.equal(category.children, undefined)
    for (const locale of ['zh', 'en']) {
      assert.equal(translate(locale, `jobs.categories.${category.id}`), jobCategoryLabels([category.id], locale)[0])
    }
  }
  assert.match(jobCategoryContext(['other'])[0].scope, /教研教学、金融、客服与客户支持/)
  assert.match(jobCategoryContext(['other'])[0].scope, /不代表不限/)
  assert.match(jobCategoryContext(['other'])[0].scope, /职能类.*游戏类/)
  assert.equal(JOB_CATEGORIES.some(c => c.id === 'corporate'), false)
  assert.equal(jobCategoryLabels(['content'])[0], '内容类')
  assert.deepEqual(normalizeSearchIntent({ jobCategories: ['corporate', 'other'] }).jobCategories, ['other'])
  assert.throws(() => normalizeJobCategories(['corporate'], { strict: true }), /岗位类别/)
})

test('selection validation rejects malformed writes and canonicalizes set order and duplicates', () => {
  assert.deepEqual(normalizeJobCategories(['quality', 'engineering', 'quality'], { strict: true }), ['engineering', 'quality'])
  for (const raw of [null, 'engineering', {}, [4], ['finance'], Array(12).fill('engineering')]) {
    assert.throws(() => normalizeJobCategories(raw, { strict: true }), /岗位类别/)
  }
  assert.deepEqual(normalizeJobCategories(['unknown', 'design', null]), ['design'])
})

test('legacy intent defaults to unlimited; category patches preserve role, keywords and cities and allow clearing', () => {
  assert.deepEqual(emptySearchIntent().jobCategories, [])
  const legacy = normalizeSearchIntent(null, { goal: '后端开发', searchTerms: ['Go'], targetCities: ['上海'] })
  assert.deepEqual(legacy.jobCategories, [])
  const selected = applyIntentPatch(legacy, { intent: { jobCategories: ['quality', 'engineering'] } })
  assert.deepEqual(selected, { ...legacy, jobCategories: ['engineering', 'quality'] })
  assert.deepEqual(applyIntentPatch(selected, { goal: '后端架构' }).jobCategories, selected.jobCategories)
  assert.deepEqual(applyIntentPatch(selected, { jobCategories: [] }).jobCategories, [])
  assert.deepEqual(applyIntentPatch(selected, { jobCategories: ['product'], intent: { jobCategories: ['other'] } }).jobCategories, ['other'])
  assert.throws(() => applyIntentPatch(selected, { intent: { jobCategories: ['invalid'] } }), /岗位类别/)
})

test('category sets invalidate role and insight keys; equivalent order and location-only edits preserve role cache keys', () => {
  const config = { goal: '后端开发', searchTerms: ['Go'] }
  const base = buildPatrolSearchProfile(config)
  const selected = buildPatrolSearchProfile({ ...config, jobCategories: ['engineering', 'quality'] })
  const reordered = buildPatrolSearchProfile({ ...config, jobCategories: ['quality', 'engineering', 'quality'] })
  assert.notEqual(base.fingerprint, selected.fingerprint)
  assert.equal(selected.fingerprint, reordered.fingerprint)
  assert.equal(selected.fingerprint, buildPatrolSearchProfile({ ...config, jobCategories: selected.jobCategories, targetCities: ['北京'] }).fingerprint)
  assert.equal(base.fingerprint, buildPatrolSearchProfile({ ...config, jobCategories: [] }).fingerprint)
  for (const keyFn of [computeInsightsIntentKey, computeInsightsDefinitionKey]) {
    for (const scope of ['target', 'all']) {
      const a = { scope, intent: { roleSummary: '后端开发', jobCategories: ['engineering'] } }
      const b = { scope, intent: { roleSummary: '后端开发', jobCategories: ['product'] } }
      assert.notEqual(keyFn(a), keyFn(b))
      assert.notEqual(keyFn({ scope, jobCategories: ['engineering'] }), keyFn({ scope, jobCategories: ['product'] }))
      assert.equal(keyFn({ scope, intent: { jobCategories: selected.jobCategories } }), keyFn({ scope, intent: { jobCategories: reordered.jobCategories } }))
    }
  }
  const job = { id: 'j', title: 'Go 后端开发', jd: '负责 Go 服务研发。' }
  const cached = { fingerprint: base.fingerprint, mode: 'llm', zone: 'rubric_v2', tier: 'good', rubric: { D: 3, E: 'unknown', L: null } }
  const resolved = resolveCachedJobMatch(cached, job, selected, 'zh')
  assert.equal(resolved.needsReview, true)
  assert.equal(resolved.zone, 'pending_local')
  assert.notEqual(resolved.match, cached)
  const preCategory = { ...cached, fingerprint: selected.fingerprint }
  assert.equal(resolveCachedJobMatch(preCategory, job, selected, 'zh').needsReview, true)
})

test('multi-select context reaches the existing semantic assessment and CUA collection without changing query terms', () => {
  const profile = buildPatrolSearchProfile({ goal: '测试开发或技术美术', searchTerms: ['UE5'], jobCategories: ['quality', 'design', 'other'] })
  assert.deepEqual(profile.searchTerms, ['UE5'])
  assert.deepEqual(profile.expandedQueries, ['UE5'])
  const payload = buildTriageSharedPayload(profile)
  assert.deepEqual(payload.candidateJobCategories.map(c => c.id), ['quality', 'design', 'other'])
  const prompt = buildRubricSystemPrompt('zh', null, true)
  assert.match(prompt, /按“或”取并集/)
  assert.match(prompt, /测试开发、技术美术/)
  assert.match(prompt, /JD 核心职责/)
  assert.doesNotMatch(buildRubricSystemPrompt('zh'), /candidateJobCategories/)
  for (const locale of ['zh', 'en']) {
    const collect = buildCuaCollectPrompt({ locale, jobCategories: ['quality', 'design'] })
    for (const label of jobCategoryLabels(['quality', 'design'], locale)) assert.ok(collect.includes(label))
  }
})

test('category-only search filters explicit occupations before AI scoring and respects cities', () => {
  const jobs = [
    { id: 'qa', title: '测试开发工程师', location: '上海', jd: '开发自动化测试平台。' },
    { id: 'ta', title: 'Technical Artist', location: '上海', jd: 'Build UE5 shader tooling.' },
    { id: 'off-city', title: '测试开发', location: '北京' },
    { id: 'unclear', title: '业务专家', location: '上海' },
    { id: 'rejected', title: '销售经理', location: '上海', match: { zone: 'rubric_v2', mode: 'llm', rubric: { categoryContext: jobCategoryContext(['quality', 'design']), D: 0, E: 'unknown', L: null, jdEvidence: [{ id: 'J1_1', text: '负责销售' }] } } },
  ]
  const result = queryJobs(jobs, { intent: { jobCategories: ['quality', 'design'], includeCities: ['上海'] } })
  assert.deepEqual(result.targetIds, ['qa', 'ta'])
  assert.deepEqual(result.pendingCategoryIds, ['unclear'])
  assert.equal(result.hasRoleGoal, true)
})

test('Product selection excludes unassessed engineering listings and keyword overlap from results while keeping an evaluable queue', () => {
  const titles = [
    '阿里云智能-AI Infra视频媒体软硬件结合优化-深圳or上海',
    '阿里云智能-行业解决方案架构师（AI Infra方向）-新金融行业线保险（上海）',
    'ATH事业群-AI Agent研发工程师/专家-AI视频生产-北京/杭州/广州/上海',
    '阿里云智能-AI Agent平台研发-上海',
  ]
  const assessed = D => ({ zone: 'rubric_v2', mode: 'llm', rubric: { categoryContext: jobCategoryContext(['product']), D, E: 'unknown', L: null, incomplete: true, jdEvidence: [{ id: 'J1_1', text: '岗位核心职责' }] } })
  const pool = [
    ...titles.map((title, i) => ({ id: `ali-${i}`, title, location: '上海', match: { zone: 'pending_local' } })),
    { id: 'product', title: 'AI 产品经理', location: '上海', match: assessed(3) },
    { id: 'engineering', title: '研发工程师', location: '上海', match: assessed(0) },
    { id: 'old-score', title: '业务专家', location: '上海', match: { zone: 'legacy_v1', tier: 'top' } },
    { id: 'off-city', title: '产品经理', location: '北京', match: assessed(3) },
  ]
  const intent = { jobCategories: ['product'], searchTerms: ['AI', 'infra', 'Agent'], includeCities: ['上海'] }
  const result = queryJobs(pool, { intent })
  assert.deepEqual(result.targetIds, ['product'])
  assert.deepEqual(result.pendingCategoryIds, ['ali-0', 'old-score'])
  const view = selectGoalCategoryJobs(selectGoalLocationJobs(pool, { intent }).jobs, { intent })
  assert.deepEqual(view.jobs.map(job => job.id), result.targetIds)
  assert.deepEqual(view.pendingJobs.map(job => job.id), result.pendingCategoryIds)
  assert.deepEqual(selectFilteredTriageJobs(pool, { viewMode: 'pending', goalMatchedIds: new Set(result.pendingCategoryIds) }).map(job => job.id), result.pendingCategoryIds)
  assert.deepEqual(selectFilteredTriageJobs(pool, { viewMode: 'pending', goalMatchedIds: new Set() }), [])
  const evaluated = pool.map(job => job.id === 'ali-0' ? { ...job, match: assessed(0) } : job.id === 'old-score' ? { ...job, match: assessed(2) } : job)
  const after = selectGoalCategoryJobs(selectGoalLocationJobs(evaluated, { intent }).jobs, { intent })
  assert.deepEqual(after.jobs.map(job => job.id), ['product', 'old-score'])
  assert.deepEqual(after.pendingJobs, [])
  assert.deepEqual(selectGoalCategoryJobs(pool).jobs, pool)
})

test('profile persistence restores multi-select, mirrors config and preserves isolation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'niuma-categories-store-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const a = new ProfileStore({ dir: join(dir, 'a'), defaultConfig: {} })
  const b = new ProfileStore({ dir: join(dir, 'b'), defaultConfig: {} })
  await a.init()
  await b.init()
  await a.transact(state => { state.intent = applyIntentPatch(state.intent, { jobCategories: ['other', 'quality'] }) })
  const restored = await new ProfileStore({ dir: join(dir, 'a'), defaultConfig: {} }).snapshot()
  assert.deepEqual(restored.intent.jobCategories, ['quality', 'other'])
  assert.deepEqual(restored.config.jobCategories, restored.intent.jobCategories)
  assert.deepEqual((await b.snapshot()).intent.jobCategories, [])
  await a.transact(state => { state.intent = applyIntentPatch(state.intent, { jobCategories: [] }) })
  assert.deepEqual((await a.snapshot()).config.jobCategories, [])
})

async function hostHarness(t, llm) {
  const dir = await mkdtemp(join(tmpdir(), 'niuma-categories-host-'))
  const harness = createFetchHarness()
  let dispose
  t.after(async () => { await dispose?.(); await rm(dir, { recursive: true, force: true }) })
  await apply({
    profileContext: { dir }, connection: harness.connection, llm,
    sessionQuery: { listSessions: async () => [], readTitleSnapshots: async () => [] },
    get() {}, on() {}, emit() {}, provide() {}, effect(fn) { dispose = fn() },
  })
  return { dir, harness, configure: config => harness.call('POST', '/api/career-agent/action', { action: 'configure', config }) }
}

test('host configure supports category-only and intent-only saves, rejects bad input atomically and invalidates discovery', async t => {
  const { dir, configure } = await hostHarness(t)
  assert.equal((await configure({ jobCategories: ['quality', 'engineering', 'quality'] })).status, 200)
  let state = await readProfileDiskState(join(dir, 'career-broker'))
  assert.deepEqual(state.intent.jobCategories, ['engineering', 'quality'])
  assert.deepEqual(state.config.jobCategories, state.intent.jobCategories)
  await mutateProfileDiskState(join(dir, 'career-broker'), next => {
    next.discoveryDirections = { fingerprint: 'old', keywords: ['Go'] }
    next.triageMeta = { autoKey: 'old' }
  })
  assert.equal((await configure({ intent: { jobCategories: ['other'] } })).status, 200)
  state = await readProfileDiskState(join(dir, 'career-broker'))
  assert.deepEqual(state.config.jobCategories, ['other'])
  assert.equal(state.discoveryDirections, null)
  assert.equal(state.triageMeta.autoKey, '')
  for (const config of [{ jobCategories: 'product' }, { intent: { jobCategories: ['invalid'] } }]) {
    assert.notEqual((await configure(config)).status, 200)
    assert.deepEqual((await readProfileDiskState(join(dir, 'career-broker'))).intent.jobCategories, ['other'])
  }
  assert.equal((await configure({ jobCategories: [] })).status, 200)
  assert.deepEqual((await readProfileDiskState(join(dir, 'career-broker'))).intent.jobCategories, [])
})

test('direction suggestions recognize category-only profiles without enabling model sharing', async t => {
  const { harness, configure } = await hostHarness(t)
  await configure({ jobCategories: ['quality'] })
  const response = await harness.call('POST', '/api/career-agent/suggest-directions', {})
  assert.equal(response.status, 200)
  assert.equal(response.json.result.hasProfile, true)
  assert.deepEqual(response.json.result.keywords, [])
  const changed = await harness.call('POST', '/api/career-agent/suggest-directions', { jobCategories: ['design'] })
  assert.notEqual(response.json.result.fingerprint, changed.json.result.fingerprint)
  const cleared = await harness.call('POST', '/api/career-agent/suggest-directions', { jobCategories: [] })
  assert.equal(cleared.json.result.hasProfile, false)
})

test('category-only suggestions send the union to the model, reuse equivalent selections and refresh when changed', async t => {
  const calls = []
  const { harness, configure } = await hostHarness(t, {
    listProviders: () => [{ id: 'mock' }],
    prepareCall: async () => ({
      async *stream(request) {
        calls.push({ system: request.system, input: JSON.parse(request.messages[0].content[0].text) })
        yield { type: 'text-delta', text: '{"directions":[],"keywords":["测试开发"]}' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  })
  await configure({ jobCategories: ['quality', 'engineering'], sendToModel: true, model: 'mock:test' })
  const suggest = input => harness.call('POST', '/api/career-agent/suggest-directions', { explicitInteractive: true, ...input })
  const first = await suggest({})
  assert.equal(first.status, 200)
  assert.deepEqual(first.json.result.keywords, ['测试开发'])
  assert.deepEqual(calls[0].input.candidateJobCategories.map(c => c.id), ['engineering', 'quality'])
  assert.match(calls[0].system, /按“或”取并集/)
  assert.deepEqual(calls[0].input.searchTerms, [])
  await suggest({ jobCategories: ['quality', 'engineering', 'quality'] })
  assert.equal(calls.length, 1)
  await configure({ intent: { jobCategories: ['design'] } })
  const second = await suggest({})
  assert.equal(second.status, 200)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].input.candidateJobCategories.map(c => c.id), ['design'])
  assert.notEqual(first.json.result.fingerprint, second.json.result.fingerprint)
})

test('a delayed suggestion for the old category cannot overwrite the new saved category', async t => {
  let release
  let entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  t.after(() => release())
  const { dir, harness, configure } = await hostHarness(t, {
    listProviders: () => [{ id: 'mock' }],
    prepareCall: async () => ({
      async *stream() {
        entered()
        await gate
        yield { type: 'text-delta', text: '{"directions":[],"keywords":["测试开发"]}' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  })
  await configure({ jobCategories: ['quality'], sendToModel: true, model: 'mock:test' })
  const pending = harness.call('POST', '/api/career-agent/suggest-directions', { explicitInteractive: true })
  await started
  await configure({ jobCategories: ['product'] })
  release()
  await pending
  const saved = await readProfileDiskState(join(dir, 'career-broker'))
  assert.deepEqual(saved.intent.jobCategories, ['product'])
  assert.equal(saved.discoveryDirections, null)
})

 test('switching selected categories never reuses another selection’s D score', () => {
  const job = { id: 'product', location: '上海', match: { zone: 'rubric_v2', mode: 'llm', rubric: {
    categoryContext: jobCategoryContext(['product']), D: 3, jdEvidence: [{ id: 'J1_1', text: '负责产品规划' }],
  } } }
  assert.deepEqual(selectGoalCategoryJobs([job], { intent: { jobCategories: ['product'] } }).jobs, [job])
  for (const categories of [['engineering'], ['quality'], ['engineering', 'product']]) {
    const result = selectGoalCategoryJobs([job], { intent: { jobCategories: categories } })
    assert.deepEqual(result.jobs, [])
    assert.deepEqual(result.pendingJobs, [job])
    assert.deepEqual(queryJobs([job], { intent: { jobCategories: categories } }).pendingCategoryIds, [job.id])
  }
  delete job.match.rubric.categoryContext
  assert.deepEqual(selectGoalCategoryJobs([job], { intent: { jobCategories: ['product'] } }).pendingJobs, [job])
})

test('switching sales, engineering and product immediately changes the actual result IDs without a model call', () => {
  const jobs = [
    { id: 'product-1', title: 'Agent Infra产品经理 - 计算', location: '上海' },
    { id: 'product-2', title: 'AI Infra 产品经理（大模型训练/推理）', location: '上海' },
    { id: 'sales', title: '商务经理', location: '上海' },
    { id: 'engineering', title: '阿里云智能-AI Agent平台研发-上海', location: '上海' },
    { id: 'ambiguous', title: '业务专家', location: '上海' },
    { id: 'off-city', title: '销售经理', location: '北京' },
  ]
  for (const [categories, expected] of [
    [['sales'], ['sales']], [['engineering'], ['engineering']],
    [['product'], ['product-1', 'product-2']], [['sales', 'engineering'], ['sales', 'engineering']],
  ]) {
    const intent = { jobCategories: categories, includeCities: ['上海'] }
    const result = queryJobs(jobs, { intent })
    const ui = selectGoalCategoryJobs(selectGoalLocationJobs(jobs, { intent }).jobs, { intent })
    assert.deepEqual(result.targetIds, expected)
    assert.deepEqual(ui.jobs.map(job => job.id), expected)
    assert.deepEqual(ui.pendingJobs.map(job => job.id), ['ambiguous'])
  }
})

test('occupation taxonomy recognizes each category and preserves specific professions over generic engineering', () => {
  for (const [title, id] of [
    ['Software Engineer', 'engineering'], ['测试开发工程师', 'quality'], ['技术产品经理', 'product'],
    ['数据分析师', 'data'], ['产品运营', 'operations'], ['Technical Artist', 'design'],
    ['市场营销经理', 'marketing'], ['Sales Engineer', 'sales'], ['供应链经理', 'retail'],
    ['内容编辑', 'content'], ['游戏策划', 'other'], ['人力资源专家', 'other'], ['客户支持专员', 'other'],
  ]) assert.equal(resolveJobCategory({ title }).id, id, title)
  for (const title of ['业务专家', 'Salesforce Specialist', 'AI Infra优化专家', '产品经理兼销售经理']) {
    assert.equal(resolveJobCategory({ title }).id, null, title)
  }
  assert.equal(resolveJobCategory({ title: '业务专家', orgUnit: '产品' }).id, null)
  assert.equal(resolveJobCategory({ title: '业务专家', sourceJobCategory: '技术类' }).id, 'engineering')
  assert.equal(resolveJobCategory({ title: '测试开发工程师', sourceJobCategory: '技术类' }).id, 'quality')
})

test('category filtering does not use resume fit, keyword overlap or another selection’s D score for named occupations', () => {
  const product = { title: 'AI Infra产品经理', jd: '与研发工程师协作，使用Go、Python。', match: { zone: 'rubric_v2', mode: 'llm', rubric: {
    categoryContext: jobCategoryContext(['product']), D: 0, jdEvidence: [{ text: '负责产品规划' }],
  } } }
  assert.equal(classifyJobCategoryFit(product, ['product']), 'match')
  assert.equal(classifyJobCategoryFit(product, ['engineering']), 'rejected')
  delete product.match
  assert.equal(classifyJobCategoryFit(product, ['product']), 'match')
  assert.equal(classifyJobCategoryFit({ title: '研发工程师', jd: '参与产品规划与销售支持' }, ['sales']), 'rejected')
})

test('saving categories through the host changes persisted result IDs and clearing restores the city-scoped pool', async t => {
  let modelCalls = 0
  const { dir, configure } = await hostHarness(t, { prepareCall() { modelCalls++; throw new Error('Category filtering must not call a model') } })
  const jobs = [
    { id: 'product', title: 'Agent Infra产品经理 - 计算', location: '上海' },
    { id: 'engineering', title: 'AI Agent研发工程师', location: '上海' },
    { id: 'sales', title: '商务经理', location: '上海' },
    { id: 'other', title: '游戏策划', location: '上海' },
    { id: 'unknown', title: '业务专家', location: '上海' },
    { id: 'off-city', title: '商务经理', location: '北京' },
  ]
  await configure({ intent: { includeCities: ['上海'] } })
  for (const [categories, expected] of [
    [['product'], ['product']], [['engineering'], ['engineering']], [['sales'], ['sales']],
    [['engineering', 'sales', 'engineering'], ['engineering', 'sales']], [['other'], ['other']],
    [[], ['product', 'engineering', 'sales', 'other', 'unknown']],
  ]) {
    const response = await configure({ jobCategories: categories })
    assert.equal(response.status, 200)
    const saved = await readProfileDiskState(join(dir, 'career-broker'))
    assert.deepEqual(saved.intent.jobCategories, normalizeJobCategories(categories))
    assert.deepEqual(saved.config.jobCategories, saved.intent.jobCategories)
    const options = { intent: saved.intent, config: saved.config }
    const ui = selectGoalCategoryJobs(selectGoalLocationJobs(jobs, options).jobs, options)
    assert.deepEqual(ui.jobs.map(job => job.id), expected)
    assert.deepEqual(queryJobs(jobs, options).targetIds, expected)
  }
  assert.equal(modelCalls, 0)
})

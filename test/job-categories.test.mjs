import assert from 'node:assert/strict'
import test from 'node:test'
import { JOB_CATEGORIES, jobCategoryTags, selectJobCategoryView } from '../src/job-categories.mjs'
import { selectActiveJobOpportunities, selectGoalLocationJobs, selectFilteredTriageJobs } from '../src/job-view-scope.mjs'
import { buildPatrolSearchProfile, resolveCachedJobMatch } from '../src/job-triage.mjs'
import { RUBRIC_PROTOCOL_VERSION } from '../src/triage-rubric.mjs'
import { queryJobs } from '../src/job-query.mjs'

const jobs = [
  { id: 'product', title: 'Agent Infra产品经理 - 计算', location: '上海' },
  { id: 'engineering', title: 'AI Agent研发工程师', location: '上海' },
  { id: 'sales', title: '商务经理', location: '上海' },
  { id: 'hybrid', title: '售前解决方案架构师', location: '上海' },
  { id: 'unknown', title: '业务专家', location: '上海' },
]
const ids = rows => rows.map(job => job.id)

test('seven broad view-only tags support overlapping occupations without industry-word precedence', () => {
  assert.equal(JOB_CATEGORIES.length, 7)
  for (const title of ['物流算法工程师', '销售系统后端开发工程师', '阿里云智能-行业解决方案架构师（AI Infra方向）-新金融行业线保险（上海）']) {
    assert.ok(jobCategoryTags({ title }).includes('engineering'), title)
    assert.ok(!jobCategoryTags({ title }).includes('corporate'), title)
  }
  assert.deepEqual(jobCategoryTags({ title: '售前解决方案架构师' }), ['engineering', 'sales'])
  assert.deepEqual(jobCategoryTags({ title: 'Technical Artist' }), ['design'])
  assert.deepEqual(jobCategoryTags({ title: '测试开发工程师' }), ['engineering'])
  assert.deepEqual(jobCategoryTags({ title: '产品运营' }), ['marketing'])
})

test('native ATS profession categories are used without treating department names or JD keywords as categories', () => {
  assert.deepEqual(jobCategoryTags({ title: '业务专家', sourceJobCategory: '产品类' }), ['product'])
  assert.deepEqual(jobCategoryTags({ title: '业务专家', sourceJobCategory: '美术' }), ['design'])
  assert.deepEqual(jobCategoryTags({ title: '解决方案架构师', sourceJobCategory: '技术类' }), ['engineering', 'sales'])
  for (const job of [
    { title: '业务专家', orgUnit: '产品', jd: '协同研发与销售' },
    { title: 'Salesforce Specialist' }, { title: 'AI Infra优化专家' },
  ]) assert.deepEqual(jobCategoryTags(job), [])
  assert.deepEqual(jobCategoryTags({ title: 'Software Engineer, SALES MANAGER' }), ['engineering', 'sales'])
})

test('same pool yields different IDs for product, sales and engineering; multi-select is a deduplicated union', () => {
  for (const [selected, expected] of [
    [['product'], ['product']], [['sales'], ['sales', 'hybrid']],
    [['engineering'], ['engineering', 'hybrid']], [['sales', 'engineering'], ['engineering', 'sales', 'hybrid']],
  ]) {
    const view = selectJobCategoryView(jobs, selected)
    assert.deepEqual(ids(view.jobs), expected)
    assert.deepEqual(ids(view.triageJobs), expected)
    assert.deepEqual(ids(view.unknownJobs), ['unknown'])
    assert.equal(view.counts.product, 1)
    assert.equal(view.counts.engineering, 2)
    assert.equal(view.counts.sales, 2)
    assert.equal(view.showChips, true)
  }
})

test('unknown jobs are collapsed at the bottom, expanded explicitly and included in triage only while expanded', () => {
  const closed = selectJobCategoryView(jobs, ['sales'])
  assert.equal(closed.narrowed, true)
  assert.deepEqual(ids(closed.triageJobs), ['sales', 'hybrid'])
  const expanded = selectJobCategoryView(jobs, ['sales'], { showUnknown: true })
  assert.deepEqual(ids(expanded.triageJobs), ['sales', 'hybrid', 'unknown'])
  assert.deepEqual(selectJobCategoryView(jobs).jobs, jobs)
  assert.deepEqual(selectJobCategoryView([jobs[4]]).jobs, [jobs[4]])
  assert.equal(selectJobCategoryView([jobs[0]]).showChips, false)
  assert.equal(selectJobCategoryView([]).showChips, false)
})

test('view filter preserves existing city exclusions, insight drilldowns and application history', () => {
  const pool = [
    ...jobs,
    { id: 'excluded', title: '产品经理', location: '北京' },
    { id: 'insight', title: '产品经理', location: '北京' },
    { id: 'applied', title: '产品经理', location: '北京', stage: 'applied', receiptCount: 1 },
  ]
  const city = selectGoalLocationJobs(pool, { intent: { includeCities: ['上海'], excludeCities: ['北京'] } })
  const active = selectActiveJobOpportunities(pool, { goalMatchedIds: new Set(ids(city.jobs)), aiOrderMap: new Map([['insight', 0]]) })
  assert.deepEqual(ids(selectJobCategoryView(active, ['product']).jobs), ['product', 'insight', 'applied'])
  const view = selectJobCategoryView(active, ['sales'])
  assert.deepEqual(ids(selectFilteredTriageJobs(view.triageJobs, { goalMatchedIds: new Set(ids(active)) })), ['sales', 'hybrid'])
})

test('view selections leave intent fingerprints, cached assessments and role-fit rejections unchanged', () => {
  const config = { goal: '产品经理', searchTerms: ['产品经理'] }
  const profile = buildPatrolSearchProfile(config)
  const job = { ...jobs[0], jd: '负责产品规划及路线图，与研发团队协作。' }
  const cached = { fingerprint: profile.fingerprint, mode: 'llm', tier: 'skip', protocolVersion: RUBRIC_PROTOCOL_VERSION,
    rubric: { D: 0, E: 0, L: null, jdEvidence: [{ id: 'J1', text: '负责产品规划及路线图' }], resumeEvidence: [] },
    updatedAt: '2026-12-01T00:00:00.000Z',
  }
  job.match = { ...cached, zone: 'rubric_v2' }
  const before = JSON.stringify({ job, config, profile, cached })
  const queryBefore = queryJobs([job], { intent: { roleSummary: '销售经理' } })
  const cacheBefore = resolveCachedJobMatch(cached, job, profile, 'zh')
  assert.equal(cacheBefore.needsReview, false)
  assert.deepEqual(queryBefore.targetIds, [])
  assert.equal(queryBefore.annotations.get(job.id).roleFit.status, 'rejected')
  for (const selected of [['product'], ['engineering'], ['sales', 'engineering'], []]) {
    selectJobCategoryView([job], selected)
    assert.equal(buildPatrolSearchProfile(config).fingerprint, profile.fingerprint)
    const resolved = resolveCachedJobMatch(cached, job, profile, 'zh')
    assert.deepEqual(resolved.match, cacheBefore.match)
    assert.equal(resolved.needsReview, false)
    assert.deepEqual(queryJobs([job], { intent: { roleSummary: '销售经理' } }), queryBefore)
  }
  assert.equal(JSON.stringify({ job, config, profile, cached }), before)
})

test('all-unknown refinements retain an expandable queue even with a selected category', () => {
  const pool = [{ id: 'unknown', title: '业务专家' }]
  const collapsed = selectJobCategoryView(pool, ['product'])
  assert.deepEqual(collapsed.jobs, [])
  assert.deepEqual(collapsed.unknownJobs, pool)
  assert.deepEqual(selectJobCategoryView(pool, ['product'], { showUnknown: true }).triageJobs, pool)
})

test('business and market development are not software development', () => {
  assert.deepEqual(jobCategoryTags({ title: '业务开发经理', sourceJobCategory: '销售类' }), ['sales'])
  assert.deepEqual(jobCategoryTags({ title: '市场开发经理', sourceJobCategory: '市场类' }), ['marketing'])
  assert.deepEqual(jobCategoryTags({ title: '软件开发经理' }), ['engineering'])
})

test('no category selection preserves unknown recommendations and tracked rows in their original order', () => {
  const ranked = [
    { id: 'insight-top', title: 'AI Infra优化专家', location: '上海' },
    jobs[0],
    { id: 'applied-unknown', title: '业务专家', stage: 'applied', receiptCount: 1 },
    jobs[1],
  ]
  for (const selected of [[], ['removed-category']]) {
    for (const showUnknown of [false, true]) {
      const view = selectJobCategoryView(ranked, selected, { showUnknown })
      assert.equal(view.jobs, ranked, 'default view must preserve the input ordering')
      assert.equal(view.triageJobs, ranked)
      assert.deepEqual(view.unknownJobs, [])
      assert.equal(view.narrowed, false)
    }
  }
  const selected = selectJobCategoryView(ranked, ['product'])
  assert.deepEqual(ids(selected.jobs), ['product'])
  assert.deepEqual(ids(selected.unknownJobs), ['insight-top', 'applied-unknown'])
  assert.equal(selected.narrowed, true)
  assert.equal(selectJobCategoryView(ranked, []).jobs, ranked, 'clearing selection restores all rows')
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { createTranslator } from '../src/i18n/index.mjs'

// Exercise the real JobsView event handlers, stubbing only host/child rendering.
// This catches wiring regressions that testing the tag helper alone misses.
const entry = fileURLToPath(new URL('../client/JobsView.jsx', import.meta.url))
const bundle = await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', jsx: 'transform',
  plugins: [{ name: 'jobs-host-shims', setup(builder) {
    builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'shim' }))
    builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'host', namespace: 'shim' }))
    builder.onResolve({ filter: /^\.\// }, args => {
      if (args.path === './i18n.jsx') return { path: 'i18n', namespace: 'shim' }
      if (args.importer === entry && !['./JobsCategoryFilter.jsx', './radio-group.js'].includes(args.path)) return { path: args.path, namespace: 'shim' }
    })
    builder.onLoad({ filter: /.*/, namespace: 'shim' }, ({ path }) => {
      let contents
      if (path === 'react') contents = `export default {
        useState: init => globalThis.__jobsHooks.state(init),
        useRef: init => globalThis.__jobsHooks.state({ current: init })[0],
        useMemo: fn => fn(), useCallback: fn => fn, useEffect: (fn, deps) => globalThis.__jobsHooks.effect(fn, deps),
        createElement: (type, props, ...children) => typeof type === 'function' && type.name === 'JobsCategoryFilter'
          ? type({ ...props, children }) : ({ type, props: { ...props, children } }), Fragment: 'fragment',
      };`
      else if (path === 'i18n') contents = `export const useI18n = () => globalThis.__jobsHooks.i18n; export const getActiveLocale = () => useI18n().locale;`
      else if (path === './shared.js') contents = `export const list = value => Array.isArray(value) ? value : []; export const hiringScopeLabel = () => '社招'; export const boardForSourceId = () => null; export const contextualBoardChannelLabel = () => ''; export const isCnBoard = () => true;`
      else if (path === './profile-storage.js') contents = `export const readProfileLocal = () => 'all'; export const writeProfileLocal = () => {};`
      else if (path === './draft-hooks.jsx') contents = `export const usePersistedDraft = () => [];`
      else if (path === './Motion.jsx') contents = `export const useRiseList = () => {};`
      else if (path === './Emblems.jsx') contents = `export const DeepSeekMark='mark', EmptySearchEmblem='empty', PatrolEmblem='patrol';`
      else if (path === './dsh-native-bridge.jsx') contents = `export const triggerWorkbenchJobsSend = () => true;`
      else contents = `export default '${path}'; export const Button='button', SegmentedControl='segments', StateDot='state-dot', Switch='switch', Tag='tag', TextShimmer='shimmer', useDismissOnOutsidePointer=()=>{}, CollectJobsPanel='collect', PendingImportsDrawer='pending', JobCard='job-card', LegacyPurgeControl='legacy', TriageReceiptBanner='receipt', Icon='icon', Section='section', PIPELINE_BUCKETS=[{id:'discovered',stages:new Set(['discovered']),label:'新机会'},{id:'applied',stages:new Set(['applied']),label:'已投递'}];`
      return { loader: 'js', contents }
    })
  } }],
})
const { default: Jobs } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`)
function nodes(root) {
  if (Array.isArray(root)) return root.flatMap(nodes)
  if (!root || typeof root !== 'object') return []
  return [root, ...nodes(root.props?.children)]
}
function textOf(root) {
  if (Array.isArray(root)) return root.map(textOf).join('')
  if (typeof root === 'string' || typeof root === 'number') return String(root)
  return root && typeof root === 'object' ? textOf(root.props?.children) : ''
}
const fixture = [
  { id: 'product', title: 'Agent Infra产品经理', location: '上海' },
  { id: 'engineering', title: '物流算法工程师', location: '上海' },
  { id: 'sales', title: '商务经理', location: '上海' },
  { id: 'hybrid', title: '售前解决方案架构师', location: '上海' },
  { id: 'unknown', title: '业务专家', location: '上海' },
  { id: 'excluded', title: '销售经理', location: '北京' },
]
function harness(t, opportunities = fixture, locale = 'zh') {
  // It is already December 24 in the profile's Shanghai time zone.
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 23, 17))
  let cursor = 0
  const state = [], calls = [], effects = []
  globalThis.__jobsHooks = { i18n: createTranslator(locale), state(init) {
    const index = cursor++
    if (!(index in state)) state[index] = typeof init === 'function' ? init() : init
    return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next }]
  }, effect(fn, deps) {
    const index = cursor++
    const prev = state[index]
    if (!prev || !deps || deps.some((value, i) => !Object.is(value, prev[i]))) effects.push(fn)
    state[index] = deps
  } }
  t.after(() => { delete globalThis.__jobsHooks })
  const act = Object.assign(async (...args) => { calls.push(args); return { ok: true } }, {
    background: async (...args) => { calls.push(args); return { ok: true, result: {} } }, notify: () => {},
  })
  const render = ({ profileKey = 'test', ...props } = {}) => {
    cursor = 0
    const tree = Jobs({ state: {
      profileKey, config: { boards: [], targetCities: ['上海'], goal: '产品经理', timezone: 'Asia/Shanghai' },
      intent: { includeCities: ['上海'], excludeCities: ['北京'] }, opportunities,
    }, act, busy: false, ...props })
    for (const effect of effects.splice(0)) effect()
    return tree
  }
  const click = (tree, label) => {
    const button = nodes(tree).find(n => n.type === 'button' && textOf(n) === label)
    assert.ok(button, `missing button: ${label}`)
    return button.props.onClick()
  }
  const jobIds = tree => nodes(tree).filter(n => n.type === 'job-card').map(n => n.props.item.id)
  return { render, click, jobIds, calls }
}

test('JobsView chips change rendered JobCards, preserve counts and select an OR union', t => {
  const h = harness(t)
  let tree = h.render()
  assert.deepEqual(h.jobIds(tree), ['product', 'engineering', 'sales', 'hybrid', 'unknown'])
  h.click(tree, '产品1'); tree = h.render()
  assert.deepEqual(h.jobIds(tree), ['product'])
  assert.ok(textOf(tree).includes('研发2'))
  h.click(tree, '销售与解决方案2'); tree = h.render()
  assert.deepEqual(h.jobIds(tree), ['product', 'sales', 'hybrid'])
  h.click(tree, '清除类别'); tree = h.render()
  assert.deepEqual(h.jobIds(tree), ['product', 'engineering', 'sales', 'hybrid', 'unknown'])
  assert.equal(h.calls.length, 0, 'local filtering must not configure the goal or call a model')
})

test('JobsView triage-preview targets selected visible jobs and excludes collapsed unknown jobs', async t => {
  const h = harness(t)
  let tree = h.render()
  h.click(tree, '销售与解决方案2'); tree = h.render()
  const evaluate = nodes(tree).find(n => n.type === 'button' && textOf(n).includes('评估当前筛选'))
  assert.ok(evaluate)
  await evaluate.props.onClick()
  assert.equal(h.calls[0][0], 'triage-preview')
  assert.equal(h.calls[0][1].filterScope, 'filtered')
  assert.deepEqual(h.calls[0][1].targetJobIds, ['sales', 'hybrid'])
  h.click(tree, '展开类别不明的岗位（1）'); tree = h.render()
  assert.deepEqual(h.jobIds(tree), ['sales', 'hybrid', 'unknown'])
  await nodes(tree).find(n => n.type === 'button' && textOf(n).includes('评估当前筛选')).props.onClick()
  assert.deepEqual(h.calls[1][1].targetJobIds, ['sales', 'hybrid', 'unknown'])
})

test('JobsView preserves tracked off-city roles and hides the category row for a single category', t => {
  const h = harness(t, [{ ...fixture[5], stage: 'applied', receiptCount: 1 }])
  const tree = h.render()
  assert.deepEqual(h.jobIds(tree), ['excluded'])
  assert.equal(nodes(tree).some(n => n.props?.['aria-label'] === '岗位类别筛选'), false)
})

test('a category plus text refinement keeps unclassified jobs accessible', t => {
  const h = harness(t)
  let tree = h.render()
  h.click(tree, '产品1'); tree = h.render()
  const search = nodes(tree).find(n => n.props?.['aria-label'] === '筛选岗位')
  assert.ok(search)
  search.props.onChange({ target: { value: '业务专家' } }); tree = h.render()
  assert.deepEqual(h.jobIds(tree), [])
  h.click(tree, '展开类别不明的岗位（1）'); tree = h.render()
  assert.deepEqual(h.jobIds(tree), ['unknown'])
})

test('an unrestricted list including unknown titles keeps the original default triage route', async t => {
  const h = harness(t)
  const tree = h.render()
  const evaluate = nodes(tree).find(n => n.type === 'button' && textOf(n).includes('评估高潜候选'))
  assert.ok(evaluate)
  await evaluate.props.onClick()
  assert.equal(h.calls[0][1].filterScope, 'default')
  assert.equal(h.calls[0][1].targetJobIds, undefined)
})

test('default JobsView preserves unknown top recommendations and counts unknown applied roles', t => {
  const rows = [
    { id: 'insight-top', title: 'AI Infra优化专家', location: '上海' },
    fixture[0],
    { id: 'applied-unknown', title: '业务专家', location: '北京', stage: 'applied', receiptCount: 1 },
    fixture[1],
  ]
  const h = harness(t, rows)
  let tree = h.render()
  assert.deepEqual(h.jobIds(tree), rows.map(job => job.id))
  const stages = nodes(tree).find(n => n.type === './LifecycleMachine.jsx')
  assert.ok(stages)
  assert.equal(stages.props.counts.applied, 1)
  assert.equal(nodes(tree).some(n => n.props?.className === 'ca-job-category-unknown'), false)
  stages.props.onSelect('applied'); tree = h.render()
  assert.deepEqual(h.jobIds(tree), ['applied-unknown'])
})

const hasClass = (node, name) => node.props?.className?.split(' ').includes(name)
const sortGroup = tree => nodes(tree).find(n => n.props?.role === 'radiogroup' && n.props['aria-label'] === '排序方式')
const sortOptions = tree => sortGroup(tree).props.children.flat().filter(n => n?.props?.role === 'radio')
const jobLists = tree => nodes(tree).filter(n => hasClass(n, 'ca-job-list'))
const listSorts = tree => jobLists(tree).map(n => n.props['data-sort'])
const isDateHeading = node => hasClass(node, 'ca-job-list-date-heading')
const dateHeadings = tree => nodes(tree).filter(isDateHeading)
const headingLabels = heading => heading.props.children.map(textOf).filter(Boolean)
const timeline = list => nodes(list).filter(n => n.type === 'job-card' || isDateHeading(n))
  .map(n => n.type === 'job-card' ? n.props.item.id : headingLabels(n))
const searchBox = tree => nodes(tree).find(n => n.props?.className === 'ca-jobs-search')
const viewMode = tree => nodes(tree).find(n => n.props?.id === 'jobs-view-mode')
const evaluate = tree => nodes(tree).find(n => n.props?.className === 'ca-triage-btn').props.onClick()
const datedRows = [
  { ...fixture[2], publishedAt: '2026-12-22' },
  { ...fixture[3], publishedAt: '2026-12-22T17:00:00Z' },
  { ...fixture[0], publishedAt: '2026-02-30' },
  fixture[4],
  { ...fixture[4], id: 'another', publishedAt: '2026-12-24' },
]

function assertSelectedSort(tree, label) {
  const options = sortOptions(tree)
  assert.deepEqual(options.map(textOf), ['推荐', '最新发布'])
  if (label === '推荐') assert.equal(dateHeadings(tree).length, 0)
  for (const option of options) {
    const selected = textOf(option) === label
    assert.equal(option.props['aria-checked'], selected)
    assert.equal(option.props.tabIndex, selected ? 0 : -1)
  }
}

test('Job sort radios move selection, focus and the tab stop together', t => {
  const h = harness(t, datedRows)
  const initial = h.render()
  const group = sortGroup(initial)
  const searchGroup = nodes(initial).find(n => hasClass(n, 'ca-jobs-search-group'))
  assert.equal(searchBox(searchGroup), searchBox(initial))
  assert.equal(searchGroup.props.children[1], group)
  assert.equal(group.props.role, 'radiogroup')
  assert.equal(group.props['aria-label'], '排序方式')
  assert.deepEqual(sortOptions(initial).map(option => option.props.title), [
    '按匹配度与默认推荐排序', '按官方发布日期从新到旧排序，无日期排在末尾',
  ])
  assertSelectedSort(initial, '推荐')
  for (const option of sortOptions(initial)) {
    assert.equal(option.type, 'button')
    assert.equal(option.props.type, 'button')
    assert.equal(nodes(option).find(n => n.type === 'svg').props['aria-hidden'], 'true')
  }
  for (const [key, expected] of [
    ['ArrowLeft', '最新发布'], ['ArrowRight', '推荐'],
    ['ArrowDown', '最新发布'], ['ArrowUp', '推荐'],
    ['End', '最新发布'], ['End', '最新发布'], ['Home', '推荐'], ['Home', '推荐'], ['Tab', '推荐'],
  ]) {
    const tree = h.render()
    const radios = sortOptions(tree)
    const focused = []
    let prevented = false
    const currentTarget = { querySelectorAll(selector) {
      assert.equal(selector, '[role="radio"]')
      return radios.map(n => ({ value: n.props.value, focus: () => focused.push(textOf(n)) }))
    } }
    sortGroup(tree).props.onKeyDown({ key, currentTarget, preventDefault: () => { prevented = true } })
    assert.equal(prevented, key !== 'Tab', key)
    assert.deepEqual(focused, key === 'Tab' ? [] : [expected], key)
    assertSelectedSort(h.render(), expected)
  }
  assert.equal(h.calls.length, 0)
})

const timelineRows = [
  ...datedRows,
  { ...fixture[1], publishedAt: '2026-12-23T16:30:00Z' },
  { ...fixture[2], id: 'older', publishedAt: '2025-12-24' },
  { ...fixture[0], id: 'ahead', publishedAt: '2026-12-25' },
  { ...fixture[0], id: 'future', publishedAt: '2026-12-26' },
  ...[17, 18, 19, 20, 21].map(day => ({ ...fixture[0], id: String(day), publishedAt: `2026-12-${day}` })),
]

test('Newest groups the last seven local days, older roles and undated roles only while selected', t => {
  const h = harness(t, timelineRows)
  const initial = h.render()
  assert.equal(dateHeadings(initial).length, 0)
  assert.deepEqual(listSorts(initial), ['default'])
  h.click(initial, '最新发布')
  const sorted = h.render()
  assert.deepEqual(listSorts(sorted), ['newest'])
  for (const heading of dateHeadings(sorted)) assert.match(heading.type, /^h[1-6]$/)
  assert.deepEqual(timeline(jobLists(sorted)[0]), [
    ['今天', '12月24日'], 'another', 'engineering', 'ahead',
    ['昨天', '12月23日'], 'hybrid',
    ['12月22日', '2天前'], 'sales',
    ['12月21日', '3天前'], '21',
    ['12月20日', '4天前'], '20',
    ['12月19日', '5天前'], '19',
    ['12月18日', '6天前'], '18',
    ['更早'], 'future', '17', 'older',
    ['未注明发布日期'], 'product', 'unknown',
  ])
  h.click(sorted, '推荐')
  const restored = h.render()
  assert.equal(dateHeadings(restored).length, 0)
  assert.deepEqual(listSorts(restored), ['default'])
  assert.deepEqual(h.jobIds(restored), h.jobIds(initial))
})

test('Newest localizes both parts of the date headings in English', t => {
  const h = harness(t, timelineRows, 'en')
  h.click(h.render(), 'Newest')
  assert.deepEqual(dateHeadings(h.render()).map(headingLabels), [
    ['Today', 'Dec 24'], ['Yesterday', 'Dec 23'],
    ['Dec 22', '2d ago'], ['Dec 21', '3d ago'], ['Dec 20', '4d ago'],
    ['Dec 19', '5d ago'], ['Dec 18', '6d ago'],
    ['Earlier'], ['No publication date'],
  ])
})

test('Newest reorders before pagination, resets expansion only on change and keeps default evaluation scope', async t => {
  const rows = Array.from({ length: 16 }, (_, i) => ({
    ...fixture[0], id: String(i), publishedAt: '2026-12-01',
  }))
  rows.push({ ...fixture[0], id: 'undated' }, { ...fixture[0], id: 'latest', publishedAt: '2026-12-03' })
  const h = harness(t, rows)
  const initial = h.render()
  assert.equal(h.jobIds(initial).length, 16)
  h.click(initial, '展开更多（还有 2 个）')
  h.click(h.render(), '推荐')
  assert.equal(h.jobIds(h.render()).length, 18)
  h.click(h.render(), '最新发布')
  const sorted = h.render()
  assertSelectedSort(sorted, '最新发布')
  assert.deepEqual(h.jobIds(sorted), ['latest', ...h.jobIds(initial).slice(0, 15)])
  assert.deepEqual(dateHeadings(sorted).map(textOf), ['更早'], 'the undated job is still on the next page')
  assert.equal(h.calls.length, 0)
  await evaluate(sorted)
  assert.equal(h.calls[0][0], 'triage-preview')
  assert.equal(h.calls[0][1].filterScope, 'default')
  assert.equal(h.calls[0][1].targetJobIds, undefined)
  h.click(h.render(), '展开更多（还有 2 个）')
  h.click(h.render(), '最新发布')
  const expanded = h.render()
  assertSelectedSort(expanded, '最新发布')
  assert.equal(h.jobIds(expanded).length, 18)
  assert.deepEqual(dateHeadings(expanded).map(textOf), ['更早', '未注明发布日期'])
  h.click(expanded, '推荐')
  assert.deepEqual(h.jobIds(h.render()), h.jobIds(initial))
})

test('Newest sorts expanded unknown jobs separately and leaves filtered evaluation IDs and counts unchanged', async t => {
  const h = harness(t, datedRows)
  h.click(h.render(), '销售与解决方案2')
  h.click(h.render(), '展开类别不明的岗位（2）')
  const original = h.render()
  assert.deepEqual(listSorts(original), ['default', 'default'])
  assert.equal(dateHeadings(original).length, 0)
  await evaluate(original)
  h.click(h.render(), '最新发布')
  const sorted = h.render()
  assert.deepEqual(listSorts(sorted), ['newest', 'newest'])
  assert.deepEqual(jobLists(sorted).map(timeline), [
    [['昨天', '12月23日'], 'hybrid', ['12月22日', '2天前'], 'sales'],
    [['今天', '12月24日'], 'another', ['未注明发布日期'], 'unknown'],
  ])
  const counts = tree => nodes(tree).find(n => n.type === './LifecycleMachine.jsx').props.counts
  assert.deepEqual(counts(sorted), counts(original))
  assert.ok(textOf(sorted).includes('销售与解决方案2'))
  await evaluate(sorted)
  assert.equal(h.calls[1][0], 'triage-preview')
  assert.equal(h.calls[1][1].filterScope, 'filtered')
  assert.deepEqual(h.calls[1][1].targetJobIds, ['sales', 'hybrid', 'unknown', 'another'])
  assert.deepEqual(h.calls[1][1], h.calls[0][1])
  h.click(sorted, '推荐')
  const restored = h.render()
  assert.deepEqual(listSorts(restored), ['default', 'default'])
  assert.equal(dateHeadings(restored).length, 0)
  assert.deepEqual(h.jobIds(restored), h.jobIds(original))
})

test('Dated short lists can be sorted without exposing a search field', t => {
  const h = harness(t, datedRows.slice(0, 3))
  const small = h.render()
  assert.equal(searchBox(small), undefined)
  assertSelectedSort(small, '推荐')
  h.click(small, '最新发布')
  assert.deepEqual(h.jobIds(h.render()), ['hybrid', 'sales', 'product'])
})

test('Newest requires a valid date in the current visible scope', t => {
  const h = harness(t, datedRows)
  h.click(h.render(), '产品1')
  const collapsed = h.render()
  assert.ok(searchBox(collapsed))
  assert.equal(sortGroup(collapsed), undefined)
  h.click(collapsed, '展开类别不明的岗位（2）')
  h.click(h.render(), '最新发布')
  const expanded = h.render()
  assert.deepEqual(listSorts(expanded), ['newest', 'newest'])
  assert.deepEqual(jobLists(expanded).map(timeline), [
    [['未注明发布日期'], 'product'],
    [['今天', '12月24日'], 'another', ['未注明发布日期'], 'unknown'],
  ])
  searchBox(expanded).props.onChange({ target: { value: '业务专家' } })
  const unknownOnly = h.render()
  assert.deepEqual(timeline(unknownOnly), [['今天', '12月24日'], 'another', ['未注明发布日期'], 'unknown'])
  searchBox(unknownOnly).props.onChange({ target: { value: '产品经理' } })
  const undated = h.render()
  assert.equal(sortGroup(undated), undefined)
  assert.deepEqual(listSorts(undated), ['default'])
  assert.equal(dateHeadings(undated).length, 0)
})

test('Newest stays out of saved and dismissed views', t => {
  const saved = datedRows.map(row => ({ ...row, feedback: { status: 'pinned' } }))
  const dismissed = datedRows.map(row => ({ ...row, id: 'hidden-' + row.id, feedback: { status: 'dismissed' } }))
  const h = harness(t, [...saved, ...dismissed])
  h.click(h.render(), '最新发布')
  h.click(h.render(), '已忽略 (5)')
  const hidden = h.render()
  assert.ok(searchBox(hidden))
  assert.equal(sortGroup(hidden), undefined)
  assert.deepEqual(listSorts(hidden), ['default'])
  assert.equal(dateHeadings(hidden).length, 0)
  assert.deepEqual(h.jobIds(hidden), dismissed.map(row => row.id))
  h.click(hidden, '返回全部在看')
  assertSelectedSort(h.render(), '推荐')
  h.click(h.render(), '最新发布')
  viewMode(h.render()).props.onChange('pinned')
  const pinned = h.render()
  assert.ok(searchBox(pinned))
  assert.equal(sortGroup(pinned), undefined)
  assert.deepEqual(listSorts(pinned), ['default'])
  assert.equal(dateHeadings(pinned).length, 0)
  assert.deepEqual(h.jobIds(pinned), saved.map(row => row.id))
  viewMode(pinned).props.onChange('all')
  assertSelectedSort(h.render(), '推荐')
})

test('Spotlight retains the original recommendation order after sorting the list', t => {
  const rows = datedRows.map(row => ({ ...row, company: row.id, match: { zone: 'rubric_v2', tier: 'top' } }))
  const h = harness(t, rows)
  h.click(h.render(), '最新发布')
  viewMode(h.render()).props.onChange('spotlight')
  const spotlight = h.render()
  const deck = nodes(spotlight).find(n => n.type === './JobsSpotlightDeck.jsx')
  assert.deepEqual(deck.props.items.map(item => item.id), rows.map(row => row.id))
  assert.equal(sortGroup(spotlight), undefined)
  assert.deepEqual(listSorts(spotlight), [])
  assert.equal(dateHeadings(spotlight).length, 0)
  viewMode(spotlight).props.onChange('all')
  assertSelectedSort(h.render(), '推荐')
})

test('Market insights retain their explicit ID order and suppress sorting', t => {
  const h = harness(t, datedRows)
  h.click(h.render(), '最新发布')
  const ids = ['unknown', 'sales', 'another', 'hybrid']
  h.render({ pendingJobFilter: { ids, label: '市场洞察' } })
  const insights = h.render()
  assert.ok(searchBox(insights))
  assert.equal(sortGroup(insights), undefined)
  assert.deepEqual(listSorts(insights), ['default'])
  assert.equal(dateHeadings(insights).length, 0)
  assert.deepEqual(h.jobIds(insights), ids)
  nodes(insights).find(n => n.props?.className === 'ca-filter-chip is-ai').props.onClick()
  assertSelectedSort(h.render(), '推荐')
})

test('Newest resets on clear, incoming search and profile switch', t => {
  const h = harness(t, datedRows)
  h.click(h.render(), '最新发布')
  searchBox(h.render()).props.onChange({ target: { value: '不存在的岗位' } })
  h.click(h.render(), '清除筛选')
  assertSelectedSort(h.render(), '推荐')
  h.click(h.render(), '最新发布')
  h.render({ pendingJobFilter: { query: '上海' } })
  assertSelectedSort(h.render(), '推荐')
  h.click(h.render(), '最新发布')
  h.render({ profileKey: 'other' })
  const switched = h.render({ profileKey: 'other' })
  assertSelectedSort(switched, '推荐')
  assert.deepEqual(h.jobIds(switched), datedRows.map(row => row.id))
})

test('Reapplying the same incoming search restores the first page in recommendation order', t => {
  const h = harness(t, Array.from({ length: 31 }, (_, i) => ({ ...datedRows[0], id: String(i) })))
  const apply = () => h.render({ pendingJobFilter: { query: '上海' } })
  apply()
  h.click(h.render(), '最新发布')
  h.click(h.render(), '展开更多（还有 1 个）')
  assert.equal(h.jobIds(h.render()).length, 31)
  apply()
  const reset = h.render()
  assertSelectedSort(reset, '推荐')
  assert.equal(h.jobIds(reset).length, 30)
})

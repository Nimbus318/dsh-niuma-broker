import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Exercise the real JobsView event handlers, stubbing only host/child rendering.
// This catches wiring regressions that testing the tag helper alone misses.
const entry = fileURLToPath(new URL('../client/JobsView.jsx', import.meta.url))
const i18nUrl = pathToFileURL(fileURLToPath(new URL('../src/i18n/index.mjs', import.meta.url))).href
const bundle = await build({
  entryPoints: [entry], bundle: true, write: false, format: 'esm', jsx: 'transform',
  plugins: [{ name: 'jobs-host-shims', setup(builder) {
    builder.onResolve({ filter: /^file:/ }, args => ({ path: args.path, external: true }))
    builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'shim' }))
    builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'host', namespace: 'shim' }))
    builder.onResolve({ filter: /^\.\// }, args => {
      if (args.path === './i18n.jsx') return { path: 'i18n', namespace: 'shim' }
      if (args.importer === entry && args.path !== './JobsCategoryFilter.jsx') return { path: args.path, namespace: 'shim' }
    })
    builder.onLoad({ filter: /.*/, namespace: 'shim' }, ({ path }) => {
      let contents
      if (path === 'react') contents = `export default {
        useState: init => globalThis.__jobsHooks.state(init),
        useRef: init => globalThis.__jobsHooks.state({ current: init })[0],
        useMemo: fn => fn(), useCallback: fn => fn, useEffect: () => {},
        createElement: (type, props, ...children) => typeof type === 'function' && type.name === 'JobsCategoryFilter'
          ? type({ ...props, children }) : ({ type, props: { ...props, children } }), Fragment: 'fragment',
      };`
      else if (path === 'i18n') contents = `import { createTranslator } from ${JSON.stringify(i18nUrl)}; const value = createTranslator('zh'); export const useI18n = () => value; export const getActiveLocale = () => 'zh';`
      else if (path === './shared.js') contents = `export const list = value => Array.isArray(value) ? value : []; export const hiringScopeLabel = () => '社招'; export const boardForSourceId = () => null; export const contextualBoardChannelLabel = () => ''; export const isCnBoard = () => true;`
      else if (path === './profile-storage.js') contents = `export const readProfileLocal = () => 'all'; export const writeProfileLocal = () => {};`
      else if (path === './draft-hooks.jsx') contents = `export const usePersistedDraft = () => [];`
      else if (path === './Motion.jsx') contents = `export const useRiseList = () => {};`
      else if (path === './dsh-native-bridge.jsx') contents = `export const triggerWorkbenchJobsSend = () => true;`
      else contents = `export default '${path}'; export const Button='button', SegmentedControl='segments', StateDot='state-dot', Switch='switch', Tag='tag', TextShimmer='shimmer', useDismissOnOutsidePointer=()=>{}, CollectJobsPanel='collect', PendingImportsDrawer='pending', JobCard='job-card', LegacyPurgeControl='legacy', TriageReceiptBanner='receipt', DeepSeekMark='mark', EmptySearchEmblem='empty', PatrolEmblem='patrol', Icon='icon', Section='section', PIPELINE_BUCKETS=[{id:'discovered',stages:new Set(['discovered']),label:'新机会'},{id:'applied',stages:new Set(['applied']),label:'已投递'}];`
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
function harness(t, opportunities = fixture) {
  let cursor = 0
  const state = [], calls = []
  globalThis.__jobsHooks = { state(init) {
    const index = cursor++
    if (!(index in state)) state[index] = typeof init === 'function' ? init() : init
    return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next }]
  } }
  t.after(() => { delete globalThis.__jobsHooks })
  const act = Object.assign(async (...args) => { calls.push(args); return { ok: true } }, {
    background: async (...args) => { calls.push(args); return { ok: true, result: {} } }, notify: () => {},
  })
  const render = () => { cursor = 0; return Jobs({ state: {
    profileKey: 'test', config: { boards: [], targetCities: ['上海'], goal: '产品经理' },
    intent: { includeCities: ['上海'], excludeCities: ['北京'] }, opportunities,
  }, act, busy: false }) }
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
  assert.equal(nodes(tree).some(n => n.props?.['aria-label'] === '岗位类型'), false)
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

test('publication filters compose with categories and triage uses the same visible scope', async t => {
  const today = new Date().toISOString()
  const old = '2020-01-01'
  const h = harness(t, [
    { ...fixture[0], publishedAt: today },
    { ...fixture[2], publishedAt: today },
    { ...fixture[3], publishedAt: old },
    fixture[1],
  ])
  let tree = h.render()
  h.click(tree, '最近一周'); tree = h.render()
  assert.deepEqual(h.jobIds(tree), ['product', 'sales'])
  h.click(tree, '销售与解决方案1'); tree = h.render()
  assert.deepEqual(h.jobIds(tree), ['sales'])
  await nodes(tree).find(n => n.type === 'button' && textOf(n).includes('评估当前筛选')).props.onClick()
  assert.deepEqual(h.calls[0][1].targetJobIds, ['sales'])
  h.click(tree, '清除类别'); tree = h.render()
  h.click(tree, '更早'); tree = h.render()
  assert.deepEqual(h.jobIds(tree), ['hybrid'])
  h.click(tree, '不限时间'); tree = h.render()
  assert.deepEqual(h.jobIds(tree), ['product', 'sales', 'hybrid', 'engineering'])
  assert.ok(textOf(tree).includes('岗位类型'))
  const dateRow = nodes(tree).find(n => n.props?.['aria-label'] === '发布时间')
  assert.ok(dateRow)
  assert.deepEqual(nodes(dateRow).filter(n => n.type === 'button').map(textOf), ['不限时间', '最近一周', '最近一个月', '更早'])
  assert.equal(h.calls.length, 1, 'changing dates must remain local')
})

test('a publication date with no matches keeps filter controls available and offers clear filters', t => {
  const h = harness(t)
  let tree = h.render()
  h.click(tree, '最近一个月'); tree = h.render()
  assert.deepEqual(h.jobIds(tree), [])
  assert.ok(textOf(tree).includes('最近一个月'))
  const clear = nodes(tree).find(n => n.type === 'button' && textOf(n).includes('清除筛选'))
  assert.ok(clear)
  clear.props.onClick(); tree = h.render()
  assert.equal(h.jobIds(tree).length, 5)
})

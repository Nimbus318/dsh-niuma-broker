import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Execute the real form's event handlers without adding a React/DOM test dependency.
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../client/GoalEditorPanel.jsx', import.meta.url))],
  bundle: true, write: false, format: 'esm', jsx: 'transform', loader: { '.svg': 'dataurl' },
  plugins: [{
    name: 'category-form-host-shims',
    setup(builder) {
      builder.onResolve({ filter: /^file:/ }, args => ({ path: args.path, external: true }))
      builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'shim' }))
      builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives', namespace: 'shim' }))
      builder.onResolve({ filter: /^\.\/i18n\.jsx$/ }, () => ({ path: 'i18n', namespace: 'shim' }))
      builder.onLoad({ filter: /.*/, namespace: 'shim' }, ({ path }) => ({
        loader: 'js',
        contents: path === 'primitives' ? 'export const Button = "button"; export const FishLogo = "svg";' : path === 'i18n'
          ? `import { createTranslator } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../src/i18n/index.mjs', import.meta.url))).href)}; export const useI18n = () => createTranslator('zh'); export const getActiveLocale = () => 'zh';`
          : `export default {
              useState: init => globalThis.__categoryFormHooks.state(init),
              useRef: init => globalThis.__categoryFormHooks.state({ current: init })[0],
              useMemo: fn => fn(), useCallback: fn => fn, useEffect: () => {},
              createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
              Fragment: 'fragment',
            };`,
      }))
    },
  }],
})
const { default: GoalEditorPanel } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`)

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
function formHarness(t, props = {}) {
  const state = []
  let cursor = 0
  const saves = []
  globalThis.__categoryFormHooks = {
    state(init) {
      const index = cursor++
      if (!(index in state)) state[index] = typeof init === 'function' ? init() : init
      return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next }]
    },
  }
  t.after(() => { delete globalThis.__categoryFormHooks })
  const render = () => {
    cursor = 0
    return GoalEditorPanel({ config: {}, busy: false, act: async (action, body) => { saves.push({ action, body }); return { ok: true } }, ...props })
  }
  const choose = (tree, label, checked) => {
    const option = nodes(tree).find(node => node.type === 'label' && textOf(node) === label)
    assert.ok(option, `missing category ${label}`)
    const input = nodes(option).find(node => node.type === 'input' && node.props.type === 'checkbox')
    input.props.onChange({ target: { checked } })
  }
  return { render, choose, saves }
}

test('goal form offers eleven independent checkboxes and saves category-only multi-selection', async t => {
  const form = formHarness(t)
  let tree = form.render()
  assert.equal(nodes(tree).filter(node => node.type === 'input' && node.props.type === 'checkbox').length, 11)
  form.choose(tree, '技术研发类', true)
  tree = form.render()
  form.choose(tree, '测试与质量类', true)
  tree = form.render()
  assert.ok(textOf(tree).includes('已选 2 类'))
  assert.equal(nodes(tree).find(node => node.type === 'button' && node.props.type === 'submit').props.disabled, false)
  await tree.props.onSubmit({ preventDefault() {} })
  assert.deepEqual(form.saves[0].body.config.jobCategories, ['engineering', 'quality'])
  assert.deepEqual(form.saves[0].body.config.intent.jobCategories, ['engineering', 'quality'])
  assert.equal(form.saves[0].body.config.goal, '')
  assert.deepEqual(form.saves[0].body.config.searchTerms, [])
})

test('saved selections can be removed or cleared without changing the target, keywords or cities', async t => {
  const config = { goal: '测试开发', searchTerms: ['Go'], targetCities: ['上海'], hiringScope: 'experienced' }
  const intent = { roleSummary: config.goal, searchTerms: config.searchTerms, includeCities: config.targetCities, jobCategories: ['quality', 'other'] }
  const form = formHarness(t, { config, intent })
  let tree = form.render()
  const remove = nodes(tree).find(node => node.props?.['aria-label'] === '移除类别：其他')
  assert.ok(remove)
  remove.props.onClick()
  tree = form.render()
  assert.ok(textOf(tree).includes('已选 1 类'))
  const clear = nodes(tree).find(node => node.type === 'button' && textOf(node) === '清空选择')
  clear.props.onClick()
  tree = form.render()
  assert.ok(textOf(tree).includes('暂不限'))
  await tree.props.onSubmit({ preventDefault() {} })
  const saved = form.saves[0].body.config
  assert.deepEqual(saved.jobCategories, [])
  assert.equal(saved.goal, config.goal)
  assert.deepEqual(saved.searchTerms, config.searchTerms)
  assert.deepEqual(saved.targetCities, config.targetCities)
})

test('only a successful save resets the result view; cancelling leaves it alone', async t => {
  let saved = 0
  let done = 0
  const form = formHarness(t, { onSaved: () => saved++, onDone: () => done++ })
  let tree = form.render()
  nodes(tree).find(node => node.type === 'button' && textOf(node) === '取消').props.onClick()
  assert.equal(saved, 0)
  assert.equal(done, 1)
  form.choose(tree, '产品类', true)
  tree = form.render()
  await tree.props.onSubmit({ preventDefault() {} })
  assert.equal(saved, 1)
  assert.equal(done, 2)
})

test('category controls remain mounted and visible through repeated toggles without a details focus lifecycle', t => {
  const form = formHarness(t)
  let tree = form.render()
  assert.equal(nodes(tree).some(node => node.type === 'details' || node.type === 'summary'), false)
  assert.ok(nodes(tree).some(node => node.type === 'fieldset'))
  for (let i = 0; i < 50; i++) {
    form.choose(tree, '产品类', i % 2 === 0)
    tree = form.render()
    const inputs = nodes(tree).filter(node => node.type === 'input' && node.props.type === 'checkbox')
    assert.equal(inputs.length, 11)
    assert.equal(inputs.some(node => node.props.hidden || node.props.onBlur), false)
    assert.equal(nodes(tree).some(node => node.props?.onBlur || node.props?.onToggle), false)
  }
})

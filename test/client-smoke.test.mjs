import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build as esbuild } from 'esbuild'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const JS_KEYWORDS = new Set([
  'abstract', 'arguments', 'async', 'await', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const',
  'continue', 'debugger', 'default', 'delete', 'do', 'double', 'else', 'enum', 'eval', 'export', 'extends', 'false',
  'final', 'finally', 'float', 'for', 'from', 'function', 'get', 'goto', 'if', 'implements', 'import', 'in', 'instanceof',
  'int', 'interface', 'let', 'long', 'native', 'new', 'null', 'of', 'package', 'private', 'protected', 'public', 'return',
  'set', 'short', 'static', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'true', 'try',
  'typeof', 'undefined', 'var', 'void', 'volatile', 'while', 'with', 'yield', 'as', 'target', 'meta',
])
const EXPR_KEYWORDS = new Set(['true', 'false', 'null', 'this', 'super'])

const BROWSER_GLOBALS = new Set([
  'Array', 'ArrayBuffer', 'BigInt', 'Boolean', 'DataView', 'Date', 'Error', 'EvalError', 'Float32Array', 'Float64Array',
  'Function', 'Infinity', 'Int8Array', 'Int16Array', 'Int32Array', 'Intl', 'JSON', 'Map', 'Math', 'NaN', 'Number', 'Object',
  'Promise', 'Proxy', 'RangeError', 'ReferenceError', 'Reflect', 'RegExp', 'Set', 'String', 'Symbol', 'SyntaxError',
  'TypeError', 'URIError', 'Uint8Array', 'Uint16Array', 'Uint32Array', 'WeakMap', 'WeakSet', 'decodeURI', 'decodeURIComponent',
  'encodeURI', 'encodeURIComponent', 'isFinite', 'isNaN', 'parseFloat', 'parseInt', 'structuredClone', 'queueMicrotask',
  'globalThis', 'window', 'self', 'document', 'navigator', 'location', 'history', 'screen', 'localStorage', 'sessionStorage',
  'console', 'fetch', 'Headers', 'Request', 'Response', 'AbortController', 'AbortSignal', 'URL', 'URLSearchParams', 'Blob',
  'File', 'FileReader', 'FormData', 'Event', 'CustomEvent', 'MessageEvent', 'MouseEvent', 'KeyboardEvent', 'PointerEvent',
  'EventTarget', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Document', 'Window', 'Range', 'Selection', 'Text',
  'ResizeObserver', 'MutationObserver', 'IntersectionObserver', 'DOMParser', 'XMLSerializer', 'WebSocket', 'EventSource',
  'TextEncoder', 'TextDecoder', 'ReadableStream', 'WritableStream', 'TransformStream', 'crypto', 'performance', 'atob', 'btoa',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'matchMedia',
  'getComputedStyle', 'alert', 'confirm', 'prompt', 'CSS', 'Image', 'Audio', 'Option', 'ClipboardItem', 'FileList', 'DataTransfer',
  'NodeFilter', 'MutationRecord', 'HTMLLinkElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLButtonElement', 'HTMLDivElement',
])

const isIdentStart = c => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$'
const isIdentPart = c => isIdentStart(c) || (c >= '0' && c <= '9')

/**
 * Finds non-property, non-keyword, >=3-char unbound identifiers in an IIFE bundle
 * produced with `minifyIdentifiers: true`. Skips method definitions `name(...) {`.
 */
function extractFreeIdentifiers(code) {
  const found = new Set()
  const len = code.length
  let i = 0
  let prevTok = 'punct'
  const templateDepth = []
  const ternaryStack = [0]

  const isMethodSignature = openParenIdx => {
    let depth = 0
    let p = openParenIdx
    while (p < len) {
      const ch = code[p]
      if (ch === '\'' || ch === '"') {
        p = skipQuoted(ch, p)
        continue
      }
      if (ch === '(') depth += 1
      else if (ch === ')') {
        depth -= 1
        if (depth === 0) {
          let k = p + 1
          while (k < len && code[k] <= ' ') k += 1
          return code[k] === '{'
        }
      }
      p += 1
    }
    return false
  }

  const skipQuoted = (quote, idx) => {
    let p = idx + 1
    while (p < len && code[p] !== quote) {
      if (code[p] === '\\') p += 2
      else p += 1
    }
    return p + 1
  }

  while (i < len) {
    const ch = code[i]
    if (ch <= ' ') {
      i += 1
      continue
    }
    if (ch === '/' && code[i + 1] === '/') {
      i += 2
      while (i < len && code[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && code[i + 1] === '*') {
      i += 2
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    if (ch === '"' || ch === '\'') {
      i = skipQuoted(ch, i)
      prevTok = 'exprEnd'
      continue
    }
    if (ch === '`') {
      i += 1
      while (i < len) {
        if (code[i] === '\\') { i += 2; continue }
        if (code[i] === '`') { i += 1; prevTok = 'exprEnd'; break }
        if (code[i] === '$' && code[i + 1] === '{') {
          i += 2
          templateDepth.push(0)
          ternaryStack.push(0)
          prevTok = 'punct'
          break
        }
        i += 1
      }
      continue
    }
    if (ch === '{') {
      if (templateDepth.length) templateDepth[templateDepth.length - 1] += 1
      ternaryStack.push(0)
      i += 1
      prevTok = '{'
      continue
    }
    if (ch === '}') {
      if (ternaryStack.length > 1) ternaryStack.pop()
      if (templateDepth.length) {
        if (templateDepth[templateDepth.length - 1] === 0) {
          templateDepth.pop()
          i += 1
          while (i < len) {
            if (code[i] === '\\') { i += 2; continue }
            if (code[i] === '`') { i += 1; prevTok = 'exprEnd'; break }
            if (code[i] === '$' && code[i + 1] === '{') {
              i += 2
              templateDepth.push(0)
              ternaryStack.push(0)
              prevTok = 'punct'
              break
            }
            i += 1
          }
          continue
        }
        templateDepth[templateDepth.length - 1] -= 1
      }
      i += 1
      prevTok = 'punct'
      continue
    }
    if (ch === '(') {
      ternaryStack.push(0)
      i += 1
      prevTok = 'punct'
      continue
    }
    if (ch === ')') {
      if (ternaryStack.length > 1) ternaryStack.pop()
      i += 1
      prevTok = 'exprEnd'
      continue
    }
    if (ch === '/' && prevTok !== 'exprEnd' && prevTok !== 'ident') {
      i += 1
      let inClass = false
      while (i < len) {
        if (code[i] === '\\') { i += 2; continue }
        if (code[i] === '[') inClass = true
        else if (code[i] === ']') inClass = false
        else if (code[i] === '/' && !inClass) { i += 1; break }
        i += 1
      }
      while (i < len && isIdentPart(code[i])) i += 1
      prevTok = 'exprEnd'
      continue
    }
    if (isIdentStart(ch)) {
      const start = i
      while (i < len && isIdentPart(code[i])) i += 1
      const word = code.slice(start, i)
      let j = i
      while (j < len && code[j] <= ' ') j += 1
      const nextCh = code[j] || ''
      const isProp = prevTok === '.'
      const inTernary = ternaryStack[ternaryStack.length - 1] > 0
      const isKey = nextCh === ':'
        && code[j + 1] !== ':'
        && !inTernary
        && (prevTok === '{' || prevTok === ',' || prevTok === ';' || prevTok === 'punct')
      const isMethod = nextCh === '(' && isMethodSignature(j)
      if (
        !isProp
        && !isKey
        && !isMethod
        && !JS_KEYWORDS.has(word)
        && !BROWSER_GLOBALS.has(word)
        && word.length >= 3
        && !word.startsWith('__')
      ) {
        found.add(word)
      }
      // esbuild can use the contextual word `of` as a local binding, as in `of / width`.
      prevTok = EXPR_KEYWORDS.has(word) ? 'exprEnd' : JS_KEYWORDS.has(word) && word !== 'of' ? 'punct' : 'ident'
      continue
    }
    if (ch >= '0' && ch <= '9') {
      while (i < len && (isIdentPart(code[i]) || code[i] === '.')) i += 1
      prevTok = 'exprEnd'
      continue
    }
    if (ch === '.' && code[i + 1] === '.' && code[i + 2] === '.') { prevTok = 'punct'; i += 3; continue }
    if (ch === '?') {
      if (code[i + 1] === '.') { prevTok = '.'; i += 2; continue }
      if (code[i + 1] === '?') { prevTok = 'punct'; i += 2; continue }
      ternaryStack[ternaryStack.length - 1] += 1
      prevTok = '?'
      i += 1
      continue
    }
    if (ch === ':') {
      if (ternaryStack[ternaryStack.length - 1] > 0) ternaryStack[ternaryStack.length - 1] -= 1
      prevTok = 'punct'
      i += 1
      continue
    }
    if ((ch === '+' && code[i + 1] === '+') || (ch === '-' && code[i + 1] === '-')) {
      prevTok = (prevTok === 'ident' || prevTok === 'exprEnd') ? 'exprEnd' : 'punct'
      i += 2
      continue
    }
    if (ch === '.') { prevTok = '.'; i += 1; continue }
    if (ch === ']') { prevTok = 'exprEnd'; i += 1; continue }
    if (ch === ',' || ch === ';') { prevTok = ch; i += 1; continue }
    prevTok = 'punct'
    i += 1
  }
  return [...found]
}

async function bundleIifeForIdentifierScan(entryOptions) {
  const res = await esbuild({
    ...entryOptions,
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    charset: 'utf8',
    jsx: 'transform',
    loader: { '.svg': 'dataurl' },
    minifyIdentifiers: true,
    minifySyntax: false,
    minifyWhitespace: false,
    define: { __CAREER_AGENT_CSS__: '""', 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'stub-externals-and-vendor',
      setup(build) {
        build.onResolve(
          { filter: /^(react|react\/jsx-runtime|react-dom|react-dom\/client|@deepseek-ai\/dsh-client-ui-primitives)$/ },
          args => ({ path: `${args.path}.cjs`, namespace: 'stub' }),
        )
        build.onResolve({ filter: /vendor\// }, args => ({ path: `${args.path}.cjs`, namespace: 'stub' }))
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'module.exports = {};', loader: 'js' }))
      },
    }],
  })
  return res.outputFiles[0].text
}

test('client production bundle and lazy chunks have zero unbound global identifiers and catch split ReferenceError regressions', async () => {
  const prodBundle = await bundleIifeForIdentifierScan({ entryPoints: [join(ROOT, 'client', 'index.jsx')] })
  assert.deepEqual(extractFreeIdentifiers(prodBundle), [])
  const chartsBundle = await bundleIifeForIdentifierScan({ entryPoints: [join(ROOT, 'client', 'market-charts.jsx')] })
  assert.deepEqual(extractFreeIdentifiers(chartsBundle), [])
  const previewsBundle = await bundleIifeForIdentifierScan({ entryPoints: [join(ROOT, 'client', 'template-gallery-previews.json')] })
  assert.deepEqual(extractFreeIdentifiers(previewsBundle), [])

  const brokenBundle = await bundleIifeForIdentifierScan({
    stdin: {
      contents: `export function brokenDismiss(flag) {
        setHistory([]);
        const spread = { ...missingProps };
        const tern = flag ? !missingFlag : false;
        const msg = \`count: \${true / missingCount}\`;
        let afterBlock = false;
        if (flag) { Number(2); } /x+/.test(missingAfterBlock);
        return [ACTIVE_TAB_KEY, spread, tern, msg, afterBlock];
      }\n`,
      resolveDir: join(ROOT, 'client'),
      loader: 'jsx',
    },
  })
  const caught = extractFreeIdentifiers(brokenBundle)
  for (const sym of ['setHistory', 'ACTIVE_TAB_KEY', 'missingProps', 'missingFlag', 'missingCount', 'missingAfterBlock']) {
    assert.ok(caught.includes(sym), `scanner should catch unbound ${sym}`)
  }
})

test('client runtime smoke mounts main panel and exercises LibrarySheet, Evidence request, and RecordEvidence sourceRef cleanly', async t => {
  const tempDir = await mkdtemp(join(tmpdir(), 'niuma-client-smoke-'))
  const tempOut = join(tempDir, 'probe.mjs')
  const globalKeys = ['window', 'document', 'sessionStorage', 'localStorage', 'fetch']
  const savedDescriptors = Object.fromEntries(
    globalKeys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
  )
  const setGlobal = (key, value) => {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true, enumerable: true })
  }

  const reactShim = `
    const buckets = new Map();
    let activeBucket = 'root';
    let cursor = 0;
    const getSlots = () => {
      if (!buckets.has(activeBucket)) buckets.set(activeBucket, []);
      return buckets.get(activeBucket);
    };
    export const __reset = () => { buckets.clear(); activeBucket = 'root'; cursor = 0; };
    export const __withFrame = (key, fn) => {
      const savedBucket = activeBucket;
      const savedCursor = cursor;
      activeBucket = key;
      cursor = 0;
      try { return fn(); } finally { activeBucket = savedBucket; cursor = savedCursor; }
    };
    const depsEqual = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
    export function useState(init) {
      const slots = getSlots();
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      return [slots[i], (next) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    }
    export function useReducer(reducer, init, initArg) {
      const slots = getSlots();
      const i = cursor++;
      if (!(i in slots)) slots[i] = initArg !== undefined ? init(initArg) : init;
      return [slots[i], (action) => { slots[i] = reducer(slots[i], action); }];
    }
    export function useRef(init) {
      const slots = getSlots();
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: init };
      return slots[i];
    }
    export function useMemo(factory, deps) {
      const slots = getSlots();
      const i = cursor++;
      const prev = slots[i];
      if (!prev || !deps || !depsEqual(prev.deps, deps)) slots[i] = { value: factory(), deps };
      return slots[i].value;
    }
    export function useCallback(fn, deps) { return useMemo(() => fn, deps); }
    export function useEffect() { cursor++; }
    export function useLayoutEffect() { cursor++; }
    export function useImperativeHandle() { cursor++; }
    export function useId() { const slots = getSlots(); const i = cursor++; slots[i] = slots[i] || ('id-' + i); return slots[i]; }
    export function useContext(ctx) { return ctx?._currentValue ?? ctx?.defaultValue ?? undefined; }
    export function useSyncExternalStore(_sub, getSnap) { return getSnap(); }
    export function createContext(defaultValue) {
      const ctx = { defaultValue, _currentValue: defaultValue, Provider: ({ value, children }) => { ctx._currentValue = value; return children; } };
      return ctx;
    }
    export const memo = (c) => c;
    export const forwardRef = (fn) => (props) => fn(props, null);
    export const Fragment = Symbol.for('react.fragment');
    export function isValidElement(x) { return Boolean(x && typeof x === 'object' && 'type' in x); }
    export function createElement(type, props, ...children) {
      const flat = children.length === 0 ? props?.children : children.length === 1 ? children[0] : children;
      return { type, props: { ...(props || {}), ...(flat !== undefined ? { children: flat } : {}) } };
    }
    export default {
      useState, useReducer, useRef, useMemo, useCallback, useEffect, useLayoutEffect, useImperativeHandle,
      useId, useContext, useSyncExternalStore, createContext, memo, forwardRef,
      Fragment, isValidElement, createElement,
    };
  `
  const primitivesShim = `
    const tagComp = (name) => ({ children, ...rest }) => ({ type: name, props: { ...rest, children } });
    export const Button = tagComp('Button');
    export const Checkbox = tagComp('Checkbox');
    export const DisclosureRow = tagComp('DisclosureRow');
    export const FenceCodeBlock = tagComp('FenceCodeBlock');
    export const FishLogo = tagComp('FishLogo');
    export const MarkdownDelegateProvider = tagComp('MarkdownDelegateProvider');
    export const MarkdownText = tagComp('MarkdownText');
    export const SegmentedControl = tagComp('SegmentedControl');
    export const ShortcutKeys = tagComp('ShortcutKeys');
    export const StateDot = tagComp('StateDot');
    export const Switch = tagComp('Switch');
    export const Tag = tagComp('Tag');
    export const TextShimmer = tagComp('TextShimmer');
    export const UserMessageBubble = tagComp('UserMessageBubble');
    export function writeClipboard() {}
    export function useClipboardCopy() { return { copied: false, onCopy: () => {} }; }
    export function useDismissOnOutsidePointer() {}
    export function useModalLayer() { return {}; }
    export function useTheme() { return { theme: 'light' }; }
    export function useLocale() { return 'zh-CN'; }
  `

  try {
    const entrySrc = `
      import { apply } from ${JSON.stringify(join(ROOT, 'client', 'index.jsx'))};
      import { Evidence, LibrarySheet } from ${JSON.stringify(join(ROOT, 'client', 'ResumeLibrary.jsx'))};
      import Jobs from ${JSON.stringify(join(ROOT, 'client', 'JobsView.jsx'))};
      import GoalEditorPanel from ${JSON.stringify(join(ROOT, 'client', 'GoalEditorPanel.jsx'))};
      import { JobCard } from ${JSON.stringify(join(ROOT, 'client', 'JobCard.jsx'))};
      import JobDetailSheet from ${JSON.stringify(join(ROOT, 'client', 'JobDetailSheet.jsx'))};
      import JobNotesSection from ${JSON.stringify(join(ROOT, 'client', 'JobNotesSection.jsx'))};
      import JobsSpotlightDeck from ${JSON.stringify(join(ROOT, 'client', 'JobsSpotlightDeck.jsx'))};
      import { AnnotatedJd } from ${JSON.stringify(join(ROOT, 'client', 'JobJdWorkbench.jsx'))};
      import MarketInsights from ${JSON.stringify(join(ROOT, 'client', 'MarketInsights.jsx'))};
      import Sources from ${JSON.stringify(join(ROOT, 'client', 'Sources.jsx'))};
      import LocalTemplatePaper from ${JSON.stringify(join(ROOT, 'client', 'LocalTemplatePaper.jsx'))};
      import { I18nProvider } from ${JSON.stringify(join(ROOT, 'client', 'i18n.jsx'))};
      import * as ReactShim from 'react';
      export { apply, Evidence, LibrarySheet, Jobs, GoalEditorPanel, JobCard, JobDetailSheet, JobNotesSection, JobsSpotlightDeck, AnnotatedJd, MarketInsights, Sources, LocalTemplatePaper, I18nProvider, ReactShim };
    `

    await esbuild({
      stdin: { contents: entrySrc, resolveDir: ROOT, loader: 'jsx' },
      bundle: true,
      format: 'esm',
      platform: 'browser',
      outfile: tempOut,
      loader: { '.svg': 'dataurl' },
      define: { __CAREER_AGENT_CSS__: '""', 'process.env.NODE_ENV': '"test"' },
      plugins: [{
        name: 'shims',
        setup(build) {
          build.onResolve({ filter: /^react$/ }, () => ({ path: 'react-shim', namespace: 'shim' }))
          build.onResolve({ filter: /^react-dom$/ }, () => ({ path: 'react-dom-shim', namespace: 'shim' }))
          build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives-shim', namespace: 'shim' }))
          build.onLoad({ filter: /^react-shim$/, namespace: 'shim' }, () => ({ contents: reactShim, loader: 'js' }))
          build.onLoad({ filter: /^react-dom-shim$/, namespace: 'shim' }, () => ({ contents: 'export function createPortal(c){return c}; export default {createPortal};', loader: 'js' }))
          build.onLoad({ filter: /^primitives-shim$/, namespace: 'shim' }, () => ({ contents: primitivesShim, loader: 'js' }))
        },
      }],
    })

    setGlobal('window', {
      location: { origin: 'http://127.0.0.1:0', pathname: '/', hash: '' },
      addEventListener() {},
      removeEventListener() {},
      setTimeout,
      clearTimeout,
      navigator: { language: 'zh-CN' },
    })
    setGlobal('document', {
      hidden: false,
      documentElement: { style: {} },
      createElement: () => ({ click() {}, setAttribute() {}, style: {} }),
      head: { appendChild() {} },
      getElementById: () => null,
      getElementsByTagName: () => [],
      querySelector: () => null,
      querySelectorAll: () => [],
    })
    setGlobal('sessionStorage', { getItem: () => null, setItem() {}, removeItem() {} })
    setGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })

    const { apply, Evidence, LibrarySheet, Jobs, GoalEditorPanel, JobCard, JobDetailSheet, JobNotesSection, JobsSpotlightDeck, AnnotatedJd, MarketInsights, Sources, LocalTemplatePaper, I18nProvider, ReactShim } = await import(tempOut)

    const renderTree = (el, keyPath = '0') => {
      if (!el || typeof el !== 'object') return el
      if (Array.isArray(el)) return el.map((child, idx) => renderTree(child, `${keyPath}.${idx}`))
      if (typeof el.type === 'function') {
        const name = el.type.name || 'anon'
        const out = ReactShim.__withFrame(`${keyPath}:${name}`, () => el.type(el.props || {}))
        return renderTree(out, `${keyPath}:${name}`)
      }
      if (el.props && 'children' in el.props) {
        return { ...el, props: { ...el.props, children: renderTree(el.props.children, `${keyPath}.c`) } }
      }
      return el
    }

    const findAll = (node, pred, out = []) => {
      if (!node || typeof node !== 'object') return out
      if (Array.isArray(node)) {
        for (const child of node) findAll(child, pred, out)
        return out
      }
      if (pred(node)) out.push(node)
      if (node.props?.children) findAll(node.props.children, pred, out)
      return out
    }

    // Both goal radio groups keep selection and keyboard focus independent.
    const renderGoal = () => {
      const tree = renderTree({ type: I18nProvider, props: { children: {
        type: GoalEditorPanel,
        props: { config: { goal: 'Product Manager' }, intent: { remotePolicy: 'allowed' }, act: async () => ({ ok: true }) },
      } } })
      return findAll(tree, n => n.props?.role === 'radiogroup')
    }
    const radiosIn = group => findAll(group, n => n.props?.role === 'radio')
    for (const { index, values, initial } of [
      { index: 0, values: ['experienced', 'campus'], initial: 'experienced' },
      { index: 1, values: ['unset', 'allowed', 'only', 'excluded'], initial: 'allowed' },
    ]) {
      ReactShim.__reset()
      const renderGroup = () => renderGoal()[index]
      const otherInitial = index === 0 ? 'allowed' : 'experienced'
      const assertSelection = value => {
        const groups = renderGoal()
        const radios = radiosIn(groups[index])
        assert.deepEqual(radios.map(n => n.props.value), values)
        assert.deepEqual(radios.filter(n => n.props['aria-checked']).map(n => n.props.value), [value])
        assert.deepEqual(radios.filter(n => n.props.tabIndex === 0).map(n => n.props.value), [value])
        assert.deepEqual(radiosIn(groups[1 - index]).filter(n => n.props['aria-checked']).map(n => n.props.value), [otherInitial])
      }
      assertSelection(initial)
      for (const value of values) {
        radiosIn(renderGroup()).find(n => n.props.value === value).props.onClick()
        assertSelection(value)
      }
      const first = values[0], last = values.at(-1)
      for (const [key, expected] of [['ArrowRight', first], ['ArrowLeft', last], ['Home', first], ['End', last], ['ArrowDown', first], ['ArrowUp', last]]) {
        const group = renderGroup()
        let focused, prevented = false
        group.props.onKeyDown({ key, preventDefault() { prevented = true }, currentTarget: {
          querySelectorAll: () => radiosIn(group).map(n => ({ value: n.props.value, focus() { focused = n.props.value } })),
        } })
        assert.ok(prevented)
        assert.equal(focused, expected)
        assertSelection(expected)
      }
      renderGroup().props.onKeyDown({ key: 'Tab', preventDefault() { assert.fail('Tab must leave the radio group') } })
    }
    ReactShim.__reset()

    // 1. Mount main slot and sidebar icon via apply(ctx)
    let mainComp = null
    const registeredSlots = []
    apply({
      workspace: {},
      slots: {
        inject(name, cb) { registeredSlots.push(name); cb() },
        register(spec, comp) { if (spec?.name === 'main') mainComp = comp; return () => {} },
      },
      events: { subscribe: () => () => {} },
      i18n: {},
    })
    assert.deepEqual(registeredSlots, ['main', 'sidebar.panellist'])
    assert.equal(typeof mainComp, 'function')
    assert.ok(renderTree({ type: mainComp, props: {} }))

    // 2. Render LibrarySheet manual ReflectionForm (exercises DIMENSION_IDS)
    const noopAct = async () => ({ ok: true, result: {} })
    noopAct.background = noopAct
    const renderLib = () => renderTree({
      type: LibrarySheet,
      props: {
        evidence: [],
        reflections: [],
        state: { intakes: [], recordings: { sources: [] } },
        config: { sources: [] },
        busy: '',
        act: noopAct,
        onResume() {},
        onClose() {},
      },
    })
    ReactShim.__reset()
    findAll(renderLib(), n => n.type === 'SegmentedControl')[0].props.onChange('reflections')
    const addBtn = findAll(renderLib(), n => n.type === 'Button' && n.props?.icon?.props?.name === 'plus')[0]
    assert.equal(typeof addBtn?.props?.onClick, 'function')
    addBtn.props.onClick()
    const options = findAll(renderLib(), n => n.type === 'option')
    assert.ok(options.length >= 6)

    // 3. Render Evidence excerpt loader (exercises shared request())
    ReactShim.__reset()
    const fetchCalls = []
    setGlobal('fetch', async (url, init) => {
      fetchCalls.push({ url, init })
      return {
        ok: true,
        status: 200,
        async json() { return { ok: true, result: { text: 'Original excerpt', deliverySummary: 'Summary' } } },
      }
    })
    const evTree = renderTree({
      type: Evidence,
      props: {
        item: { id: 'ev-dsh-1', sourceId: 'dsh-session', status: 'approved', title: 'Shipped', text: 'Built' },
        config: { sources: [{ id: 'dsh-session' }] },
        busy: '',
        act: noopAct,
      },
    })
    const detailsEl = findAll(evTree, n => n.type === 'details')[0]
    await detailsEl.props.onToggle({ currentTarget: { open: true } })
    assert.equal(fetchCalls.length, 1)
    assert.equal(fetchCalls[0].url, 'api/career-agent/action')

    // 4. Render LibrarySheet in RecordEvidence mode and verify sourceRef input renders cleanly
    ReactShim.__reset()
    findAll(renderLib(), n => n.type === 'Button' && n.props?.icon?.props?.name === 'plus')[0].props.onClick()
    const sourceRefInputs = findAll(renderLib(), n => n.type === 'input' && /PR|Issue|Doc|RFC/i.test(String(n.props?.placeholder || '')))
    assert.equal(sourceRefInputs.length, 1, 'RecordEvidence should render sourceRef input')

    // 5. Render JobsView in Spotlight mode AND switch to All Roles + Scope Filter tabs cleanly
    ReactShim.__reset()
    const jobsState = {
      profileKey: 'smoke-profile',
      mode: 'search',
      config: {
        goal: 'AI Infra',
        searchTerms: ['AI Infra'],
        boards: [{ provider: 'moka', slug: 'deepseek-experienced', company: 'DeepSeek' }, { provider: 'amazon', slug: 'amazon', company: 'Amazon' }],
        sources: [],
        sendToModel: false,
      },
      watch: { running: false, results: [{ sourceId: 'moka:deepseek-experienced', status: 'ok', count: 0 }] },
      triageSummary: { evaluatedCount: 2, rubricV2Count: 2, legacyCount: 1, unreviewedCount: 0, basisResume: { title: '通用简历', versionTag: 'v1' } },
      opportunities: [
        {
          id: 'j-spot-1',
          sourceId: 'moka:deepseek-experienced',
          company: 'DeepSeek',
          title: 'AI Infra 研发',
          location: '北京',
          stage: 'discovered',
          receipts: [],
          match: { zone: 'rubric_v2', tier: 'top', mode: 'llm', reason: '高度匹配', rubric: { D: 3, E: 3, L: null, jdEvidence: [{ id: 'J1', text: 'AI Infra' }], resumeEvidence: [{ id: 'R1', text: 'AI Infra' }] } },
        },
        {
          id: 'j-amazon-1', sourceId: 'amazon:amazon', company: 'Amazon',
          title: 'AI Infra Engineer', location: '上海', stage: 'discovered', receipts: [],
          match: { zone: 'rubric_v2', tier: 'top', mode: 'llm', rubric: { D: 3, E: 3, L: null } },
        },
        {
          id: 'j-pinned-1',
          company: 'MiniMax',
          title: '推理引擎开发',
          publishedAt: '2026-12-03',
          location: '上海',
          stage: 'discovered',
          receipts: [],
          feedback: { status: 'pinned' },
          match: { zone: 'rubric_v2', tier: 'top', mode: 'llm', reason: '已收藏对口岗', rubric: { D: 3, E: 3, L: null, jdEvidence: [{ id: 'J1', text: '推理引擎' }], resumeEvidence: [{ id: 'R1', text: '推理引擎' }] } },
        },
        {
          id: 'j-closed-1',
          sourceId: 'moka:deepseek-experienced',
          company: 'DeepSeek',
          title: '已关闭历史岗',
          location: '北京',
          stage: 'discovered',
          closedAt: '2026-11-28T00:00:00Z',
          receipts: [],
          match: { zone: 'rubric_v2', tier: 'good', mode: 'llm', reason: '历史已关闭', rubric: { D: 2, E: 2, L: null, jdEvidence: [{ id: 'J1', text: 'AI' }], resumeEvidence: [{ id: 'R1', text: 'AI' }] } },
        },
        {
          id: 'j-dismissed-1',
          company: 'OtherCo',
          title: '销售总监',
          location: '杭州',
          stage: 'discovered',
          receipts: [],
          feedback: { status: 'dismissed', reason: 'direction' },
          match: { zone: 'legacy_v1', tier: 'skip', mode: 'llm', score: 20, reason: '不符' },
        },
      ],
      pendingOpportunities: [],
      recordings: { sources: [] },
      notifications: [],
      intakes: [{ id: 'intake-1', status: 'pending', kind: 'receipt', opportunityId: 'j-spot-1', summary: 'Submitted' }],
      personalSync: { items: {} },
    }
    const renderJobs = (inSidebar = false, jobsAct = noopAct) => renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: Jobs,
          props: {
            state: jobsState,
            inSidebar,
            act: jobsAct,
            busy: '',
            onOpenJob: () => {},
            onClearFocus: () => {},
            onResume: () => {},
            onSources: () => {},
          },
        },
      },
    })
    const spotlightTree = renderJobs(false)
    assert.equal(findAll(spotlightTree, n => n.type === 'select').length, 0, 'Patrol bar must use custom PatrolCadencePicker instead of native <select>')
    assert.equal(findAll(spotlightTree, n => n.props?.className === 'ca-watch-freq-trigger').length, 1)
    assert.equal(findAll(spotlightTree, n => n.props?.className === 'ca-sb-intake-foot').length, 1, 'Standalone mode must still render pending intake confirm/dismiss controls')
    assert.ok(findAll(spotlightTree, n => n.props?.['data-surface'] === 'jobs-spotlight').length === 1)
    assert.ok(findAll(spotlightTree, n => String(n.props?.className || '').split(/\s+/).includes('ca-pin-btn')).length >= 1)
    const modeTab = findAll(spotlightTree, n => n.type === 'SegmentedControl' && n.props?.id === 'jobs-view-mode')[0]
    assert.ok(modeTab, 'Top mode SegmentedControl should render')
    assert.deepEqual(modeTab.props?.options?.map(o => o.value), ['spotlight', 'all', 'pinned'])
    modeTab.props.onChange('all')
    const allRolesTree = renderJobs()
    assert.equal(findAll(allRolesTree, n => n.type === 'SegmentedControl' && n.props?.id === 'jobs-scope-filter').length, 0)
    assert.ok(findAll(allRolesTree, n => n.props?.className === 'ca-jobs-list-bar').length === 1)
    const publicationNodes = tree => findAll(tree, n => n.props?.className === 'ca-jc-publication')
    const calendarLeaves = tree => findAll(tree, n => n.props?.className === 'ca-calendar-leaf')
    const checkCardAvatar = article => {
      const [eyebrow] = article.props.children
      const avatars = eyebrow.props.children.filter(n => /\bca-(?:company-logo|app-badge)\b/.test(n?.props?.className))
      assert.equal(avatars.length, 1, 'The company avatar stays in the eyebrow without a flip wrapper')
      assert.equal(calendarLeaves(article).length, 0, 'Only the detail sheet shows a calendar')
    }
    const orderButton = (tree, order) => findAll(tree, n => n.props?.role === 'radio' && n.props.value === order)[0]
    orderButton(allRolesTree, 'newest').props.onClick()
    const newestTree = renderJobs()
    for (const [tree, order] of [[allRolesTree, 'default'], [newestTree, 'newest']]) {
      assert.equal(orderButton(tree, order).props['aria-checked'], true)
      const cards = findAll(tree, n => n.type === 'article' && n.props?.['data-job-id'])
      assert.ok(cards.length >= 2)
      assert.equal(publicationNodes(cards).length, 1, 'Both dated and undated cards stay visible')
      for (const card of cards) {
        checkCardAvatar(card)
        const role = jobsState.opportunities.find(item => item.id === card.props['data-job-id'])
        assert.equal(publicationNodes(card).length, role.publishedAt ? 1 : 0)
      }
    }
    orderButton(newestTree, 'default').props.onClick()
    const watchChip = findAll(allRolesTree, n => n.type === 'button' && String(n.props?.className || '').includes('ca-watch-source'))[0]
    assert.ok(watchChip, 'Watch source chip should render')
    const watchCountNode = findAll(watchChip, n => n.type === 'small')[0]
    assert.equal(watchCountNode?.props?.children, 1)
    watchChip.props.onClick()
    const filteredRolesTree = renderJobs()
    const secondChip = findAll(filteredRolesTree, n => n.type === 'button' && String(n.props?.className || '').includes('ca-watch-source'))[1]
    assert.equal(findAll(secondChip, n => n.type === 'small')[0]?.props?.children, 1)
    assert.equal(findAll(filteredRolesTree, n => n.props?.['data-job-id'] === 'j-amazon-1').length, 0)
    assert.equal(findAll(filteredRolesTree, n => n.props?.className === 'ca-active-filters').length, 0)
    const listBar = findAll(filteredRolesTree, n => n.props?.className === 'ca-jobs-list-bar')[0]
    const activeChip = findAll(listBar, n => n.type === 'button' && String(n.props?.className || '').includes('ca-filter-chip'))[0]
    assert.ok(activeChip)
    assert.ok(activeChip.props?.title, 'Filter chip exposes full label tooltip on hover')
    assert.equal(findAll(activeChip, n => n.props?.className === 'ca-filter-chip-text').length, 1, 'Filter chip wraps text in single-line ellipsis span')
    modeTab.props.onChange('pinned')
    const pinnedTree = renderJobs()
    const pinnedCards = findAll(pinnedTree, n => n.type === 'article' && String(n.props?.className || '').includes('ca-job-card'))
    assert.equal(pinnedCards.length, 1)
    assert.equal(pinnedCards[0].props?.['data-job-id'], 'j-pinned-1')

    // Saving a city intent must remove excluded discovery cards from both Jobs surfaces and batch evaluation.
    ReactShim.__reset()
    jobsState.intent = { roleSummary: '产品经理', includeCities: ['上海'], excludeCities: ['杭州', '北京', '深圳'], remotePolicy: 'allowed' }
    jobsState.opportunities.push(
      { id: 'j-sh-eval', company: 'TestCo', title: '已评估上海产品经理', location: '上海', stage: 'discovered', match: { zone: 'rubric_v2', tier: 'top', mode: 'llm', rubric: { D: 3, E: 3, L: null, incomplete: false } } },
      { id: 'j-sh-new', company: 'TestCo', title: '大数据产品经理', location: '上海', stage: 'discovered', match: { zone: 'pending_local' } },
      { id: 'j-sh-bj-new', company: 'TestCo', title: '数据产品经理', location: '上海 / 北京', stage: 'discovered', match: { zone: 'pending_local' } },
      { id: 'j-bj-hz-new', company: 'TestCo', title: '数据产品经理', location: '北京 / 杭州', stage: 'discovered', match: { zone: 'pending_local' } },
      { id: 'j-bj-saved', company: 'TestCo', title: '已投递产品经理', location: '北京', stage: 'submitted', receiptCount: 1, match: { zone: 'pending_local' } },
    )
    const goalModeTab = findAll(renderJobs(), n => n.type === 'SegmentedControl' && n.props?.id === 'jobs-view-mode')[0]
    goalModeTab.props.onChange('spotlight')
    const goalSpotlight = renderJobs()
    assert.equal(findAll(goalSpotlight, n => n.type === 'SegmentedControl' && n.props?.id === 'jobs-view-mode')[0]?.props?.value, 'spotlight')
    assert.equal(findAll(goalSpotlight, n => n.props?.['data-surface'] === 'jobs-spotlight').length, 1)
    assert.equal(findAll(goalSpotlight, n => n.props?.['data-job-id'] === 'j-sh-eval').length, 1)
    assert.equal(findAll(goalSpotlight, n => n.props?.['data-job-id'] === 'j-spot-1').length, 0, 'Excluded Beijing role leaves Spotlight')
    goalModeTab.props.onChange('all')
    const goalAllTree = renderJobs()
    const goalCardIds = findAll(goalAllTree, n => n.type === 'article' && String(n.props?.className || '').includes('ca-job-card'))
      .map(n => n.props?.['data-job-id'])
    assert.ok(goalCardIds.includes('j-sh-new'))
    assert.ok(goalCardIds.includes('j-sh-bj-new'), 'Mixed Shanghai / Beijing role has an eligible city')
    assert.ok(goalCardIds.includes('j-bj-saved'), 'Applied history remains accessible')
    assert.ok(!goalCardIds.includes('j-spot-1'))
    assert.ok(!goalCardIds.includes('j-bj-hz-new'))
    const previewCalls = []
    const goalAct = async () => ({ ok: true, result: {} })
    goalAct.background = async (action, payload) => {
      previewCalls.push({ action, payload })
      return { ok: true, result: {} }
    }
    const evalTree = renderJobs(false, goalAct)
    const evalButton = findAll(evalTree, n => n.type === 'Button' && String(n.props?.className || '').includes('ca-triage-btn'))[0]
    await evalButton.props.onClick()
    assert.equal(previewCalls[0]?.action, 'triage-preview')
    assert.equal(previewCalls[0]?.payload?.filterScope, 'default', 'Saved city goal uses server default scope rather than permanent narrowed filter mode')
    assert.equal(previewCalls[0]?.payload?.targetJobIds, undefined)

    // Narrowing with an active search query still submits filtered goal-matched IDs (skipping saved off-goal roles)
    const searchInput = findAll(evalTree, n => n.type === 'input' && String(n.props?.className || '').includes('ca-jobs-search'))[0]
    searchInput.props.onChange({ target: { value: '产品经理' } })
    const filteredEvalTree = renderJobs(false, goalAct)
    const filteredEvalButton = findAll(filteredEvalTree, n => n.type === 'Button' && String(n.props?.className || '').includes('ca-triage-btn'))[0]
    await filteredEvalButton.props.onClick()
    assert.equal(previewCalls[1]?.action, 'triage-preview')
    assert.equal(previewCalls[1]?.payload?.filterScope, 'filtered')
    assert.ok(previewCalls[1]?.payload?.targetJobIds.includes('j-sh-new'))
    assert.ok(!previewCalls[1]?.payload?.targetJobIds.includes('j-bj-saved'), 'Saved off-goal role does not consume an evaluation slot')
    assert.ok(!previewCalls[1]?.payload?.targetJobIds.includes('j-bj-hz-new'))

    // Location-goal empty states in both All and Spotlight explain the city constraint and offer Edit Career Goal
    ReactShim.__reset()
    const locEmptyState = {
      ...jobsState,
      intent: { roleSummary: '产品经理', includeCities: ['上海'], excludeCities: ['北京'], remotePolicy: 'excluded' },
      opportunities: [
        { id: 'j-only-bj', company: 'TestCo', title: '北京产品经理', location: '北京', stage: 'discovered', match: { zone: 'pending_local' } },
      ],
      triageSummary: { evaluatedCount: 0, rubricV2Count: 0, legacyCount: 0, unreviewedCount: 0, eligibleCount: 0 },
    }
    const renderLocEmpty = () => renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: Jobs,
          props: { state: locEmptyState, act: noopAct, busy: '', onOpenJob: () => {}, onClearFocus: () => {}, onResume: () => {}, onSources: () => {} },
        },
      },
    })
    const emptyAllTree = renderLocEmpty()
    const emptyAllJson = JSON.stringify(emptyAllTree)
    assert.match(emptyAllJson, /当前地点目标下暂无岗位|No roles match your location goal/)
    assert.match(emptyAllJson, /修改求职目标|Edit career goal/)
    const emptyModeTab = findAll(emptyAllTree, n => n.type === 'SegmentedControl' && n.props?.id === 'jobs-view-mode')[0]
    emptyModeTab.props.onChange('spotlight')
    const locEmptySpotJson = JSON.stringify(renderLocEmpty())
    assert.match(locEmptySpotJson, /当前地点目标下暂无岗位|No roles match your location goal/)
    assert.match(locEmptySpotJson, /修改求职目标|Edit career goal/)
    assert.doesNotMatch(locEmptySpotJson, /AI 评估高潜候选|Evaluate top candidates/)

    // Regression: GoalEditorPanel switching remote-only -> remote-excluded works even when role text is empty and keeps remote controls visible
    ReactShim.__reset()
    const goalPatches = []
    const editorAct = async (action, payload) => {
      goalPatches.push({ action, payload })
      return { ok: true }
    }
    editorAct.background = editorAct
    const renderEditor = (props = {}) => renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: GoalEditorPanel,
          props: {
            config: { goal: '', targetCities: ['远程'], searchTerms: [] },
            intent: { roleSummary: '', searchTerms: [], includeCities: [], excludeCities: [], remotePolicy: 'only' },
            patrolProfile: {},
            act: editorAct,
            busy: '',
            ...props,
          },
        },
      },
    })
    const editorTree0 = renderEditor()
    const excludeRemoteBtn = findAll(editorTree0, n => n.type === 'button' && /不看远程|No remote|Exclude remote/i.test(JSON.stringify(n)))[0]
    assert.ok(excludeRemoteBtn, 'GoalEditorPanel must keep remote controls visible when reopened with remote-only and empty role text')
    excludeRemoteBtn.props.onClick()
    const editorTree1 = renderEditor()
    const formEl = findAll(editorTree1, n => n.type === 'form')[0]
    await formEl.props.onSubmit({ preventDefault() {} })
    assert.equal(goalPatches[0]?.action, 'configure')
    assert.deepEqual(goalPatches[0]?.payload?.config?.targetCities, [])
    assert.equal(goalPatches[0]?.payload?.config?.intent?.remotePolicy, 'excluded')
    assert.deepEqual(goalPatches[0]?.payload?.config?.intent?.includeCities, [])

    // Regression: GoalEditorPanel preserves non-canonical remote aliases such as 居家办公 via shared isRemoteAlias
    ReactShim.__reset()
    const aliasTree = renderEditor({
      config: { goal: 'Go 后端', targetCities: ['居家办公'], searchTerms: ['Go'] },
      intent: { roleSummary: 'Go 后端', searchTerms: ['Go'], includeCities: ['居家办公'], excludeCities: [], remotePolicy: 'unset' },
    })
    const aliasForm = findAll(aliasTree, n => n.type === 'form')[0]
    await aliasForm.props.onSubmit({ preventDefault() {} })
    assert.equal(goalPatches[1]?.payload?.config?.intent?.remotePolicy, 'allowed')
    assert.deepEqual(goalPatches[1]?.payload?.config?.intent?.includeCities, [])

    // Regression: typing "remote" into city input then explicitly clicking "No remote" preserves "excluded" on save
    ReactShim.__reset()
    const overrideTree0 = renderEditor({
      config: { goal: 'Go 后端', targetCities: [], searchTerms: ['Go'] },
      intent: { roleSummary: 'Go 后端', searchTerms: ['Go'], includeCities: [], excludeCities: [], remotePolicy: 'unset' },
    })
    const cityInputEl = findAll(overrideTree0, n => n.type === 'input' && n.props?.className === 'ca-goal-term-input')[0]
    cityInputEl.props.onChange({ target: { value: 'remote' } })
    const overrideTree1 = renderEditor({
      config: { goal: 'Go 后端', targetCities: [], searchTerms: ['Go'] },
      intent: { roleSummary: 'Go 后端', searchTerms: ['Go'], includeCities: [], excludeCities: [], remotePolicy: 'unset' },
    })
    const noRemoteBtn = findAll(overrideTree1, n => n.type === 'button' && /不看远程|No remote|Exclude remote/i.test(JSON.stringify(n)))[0]
    noRemoteBtn.props.onClick()
    const overrideTree2 = renderEditor({
      config: { goal: 'Go 后端', targetCities: [], searchTerms: ['Go'] },
      intent: { roleSummary: 'Go 后端', searchTerms: ['Go'], includeCities: [], excludeCities: [], remotePolicy: 'unset' },
    })
    const overrideForm = findAll(overrideTree2, n => n.type === 'form')[0]
    await overrideForm.props.onSubmit({ preventDefault() {} })
    assert.equal(goalPatches[2]?.payload?.config?.intent?.remotePolicy, 'excluded')
    assert.deepEqual(goalPatches[2]?.payload?.config?.intent?.includeCities, [])

    // Regression: in compact sidebar mode, WatchTransparencyBar still collapses/expands when a company filter is active
    ReactShim.__reset()
    const renderCompactWatchJobs = () => renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: Jobs,
          props: {
            inSidebar: true,
            pendingJobFilter: { company: { key: 'greenhouse:acme', label: 'Acme' }, nonce: 1 },
            state: {
              config: { goal: 'AI Infra', targetCities: ['杭州'], mode: 'search', boards: [{ provider: 'greenhouse', slug: 'acme', company: 'Acme' }], searchTerms: ['GPU'] },
              opportunities: [{ id: 'o1', company: 'Acme', title: 'GPU Infra', stage: 'discovered', sourceId: 'greenhouse:acme' }],
              evidence: [],
              resumes: [],
              notifications: [],
              recordings: { interviews: [] },
              personalSync: { items: {} },
              intakes: [],
              activeOperations: [],
            },
            act: noopAct,
            busy: '',
            onOpenJob: () => {},
            onResume: () => {},
            onSources: () => {},
          },
        },
      },
    })
    const compactJobsTree = renderCompactWatchJobs()
    assert.equal(findAll(compactJobsTree, n => n.props?.className === 'ca-goal-city-badge').length, 1, 'Goal anchor pill surfaces added targetCities badge')
    assert.equal(JSON.stringify(findAll(compactJobsTree, n => n.props?.className === 'ca-goal-city-badge')[0]).includes('杭州'), true)
    assert.equal(findAll(compactJobsTree, n => n.props?.className === 'ca-watch-strip').length, 0, 'Compact patrol strip starts folded even when a company filter is active')
    const expandWatchBtn = findAll(compactJobsTree, n => n.type === 'button' && n.props?.className === 'ca-watch-fold-btn')[0]
    assert.ok(expandWatchBtn)
    expandWatchBtn.props.onClick()
    const expandedCompactTree = renderCompactWatchJobs()
    assert.equal(findAll(expandedCompactTree, n => n.props?.className === 'ca-watch-strip').length, 1, 'Clicking fold chevron expands patrol strip')
    const collapseWatchBtn = findAll(expandedCompactTree, n => n.type === 'button' && n.props?.className === 'ca-watch-fold-btn')[0]
    collapseWatchBtn.props.onClick()
    const recollapsedCompactTree = renderCompactWatchJobs()
    assert.equal(findAll(recollapsedCompactTree, n => n.props?.className === 'ca-watch-strip').length, 0, 'Clicking fold chevron collapses patrol strip even while company filter is active')

    // 6. E1: ResumeLibrary must not hardcode x-resume-explicit-ai (respects user's sendToModel=false boundary)
    const resumeLibSrc = await readFile(join(ROOT, 'client', 'ResumeLibrary.jsx'), 'utf8')
    assert.equal(resumeLibSrc.includes('x-resume-explicit-ai'), false)

    // 7. F3: Saved legacy job.probes remain accessible in AnnotatedJd even without lookupTerms
    ReactShim.__reset()
    const legacyJdTree = renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: AnnotatedJd,
          props: {
            job: {
              id: 'j-legacy-probe',
              company: 'MockCo',
              title: 'AI Infra',
              jd: '熟悉 RDMA 与 Kubernetes。',
              intel: { roleRealism: '偏底层方向', insights: [], riskNotes: [], diligence: [] },
              probes: [{ term: 'RDMA', isBonus: false, summary: '远程直接内存访问', messages: [{ role: 'user', text: '追问 RDMA' }] }],
            },
            state: { resumes: [], evidence: [], reflections: [], config: {}, activeOperations: [] },
            tailoredResumes: [],
            busy: '',
            act: noopAct,
          },
        },
      },
    })
    const learnTab = findAll(legacyJdTree, n => n.type === 'button' && n.props?.role === 'tab')[0]
    assert.ok(learnTab, 'Learn tab must render')
    const learnTabCount = findAll(learnTab, n => n.type === 'span' && n.props?.className === 'ca-jd-lens-count')[0]
    assert.equal(learnTabCount?.props?.children, 1)
    learnTab.props.onClick()
    const openLearnTree = renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: AnnotatedJd,
          props: {
            job: {
              id: 'j-legacy-probe',
              company: 'MockCo',
              title: 'AI Infra',
              jd: '熟悉 RDMA 与 Kubernetes。',
              intel: { roleRealism: '偏底层方向', insights: [], riskNotes: [], diligence: [] },
              probes: [{ term: 'RDMA', isBonus: false, summary: '远程直接内存访问', messages: [{ role: 'user', text: '追问 RDMA' }] }],
            },
            state: { resumes: [], evidence: [], reflections: [], config: {}, activeOperations: [] },
            tailoredResumes: [],
            busy: '',
            act: noopAct,
          },
        },
      },
    })
    const topicBtns = findAll(openLearnTree, n => n.type === 'button' && String(n.props?.className || '').includes('ca-jd-topic-pill'))
    assert.ok(topicBtns.some(btn => findAll(btn, c => c.type === 'span' && c.props?.children === 'RDMA').length > 0))

    // 7b. Regression: matched resume terms stay out of learnItems even if previously probed, and clicking them never fires jd-probe
    ReactShim.__reset()
    let matchProbeCalls = 0
    const matchAct = Object.assign(async action => {
      if (action === 'jd-probe') matchProbeCalls += 1
      return { ok: true }
    }, { background: async () => ({ ok: true }) })
    const matchProps = {
      job: {
        id: 'j-match-no-probe',
        company: 'MockCo',
        title: 'Infra',
        jd: '熟悉 Kubernetes 与 RDMA 调优。',
        intel: { roleRealism: '偏底层', insights: [], riskNotes: [], diligence: [], lookupTerms: ['RDMA'] },
        probes: [{ term: 'Kubernetes', isBonus: false, summary: '历史误查缓存', messages: [] }],
      },
      state: {
        resumes: [{ id: 'r-1', status: 'approved', text: '负责 Kubernetes 集群调度架构开发' }],
        evidence: [],
        reflections: [],
        config: {},
        activeOperations: [],
      },
      tailoredResumes: [],
      busy: '',
      act: matchAct,
    }
    const matchTree = renderTree({ type: I18nProvider, props: { children: { type: AnnotatedJd, props: matchProps } } })
    const matchLearnTab = findAll(matchTree, n => n.type === 'button' && n.props?.role === 'tab')[0]
    assert.equal(findAll(matchLearnTab, n => n.type === 'span' && n.props?.className === 'ca-jd-lens-count')[0]?.props?.children, 1)
    const k8sMark = findAll(matchTree, n => n.type === 'mark' && n.props?.['data-jd-term'] === 'kubernetes')[0]
    assert.ok(k8sMark && String(k8sMark.props?.className || '').includes('is-match'))
    k8sMark.props.onClick()
    const afterMatchClick = renderTree({ type: I18nProvider, props: { children: { type: AnnotatedJd, props: matchProps } } })
    assert.equal(matchProbeCalls, 0, 'Clicking a matched JD term must never invoke jd-probe')
    assert.ok(findAll(afterMatchClick, n => n.type === 'mark' && n.props?.['data-jd-term'] === 'kubernetes' && String(n.props?.className || '').includes('is-pinned')).length > 0)
    const afterLearnTab = findAll(afterMatchClick, n => n.type === 'button' && n.props?.role === 'tab')[0]
    assert.equal(afterLearnTab?.props?.['aria-selected'], false, 'Clicking a matched term must not open unlisted terms panel')

    // 8. F5: Empty Spotlight deck shows Eval button when pending manual roles exist
    ReactShim.__reset()
    const emptySpotTree = renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: JobsSpotlightDeck,
          props: {
            items: [],
            opportunitiesCount: 1,
            pendingManualCount: 1,
            triage: { unreviewedCount: 0, legacyCount: 0 },
            onRunBatchTriage: () => {},
            onSwitchToAll: () => {},
          },
        },
      },
    })
    const evalButtons = findAll(emptySpotTree, n => n.type === 'Button' && n.props?.variant === 'primary')
    assert.equal(evalButtons.length, 1, 'Empty spotlight deck must offer eval CTA when pending manual jobs exist')

    // 9. Insights v4: Day-1 honest banner, 4-band mature layout, gating, anomaly-only company CTAs, Band 4, and privacy gate
    ReactShim.__reset()
    let day1OpenedJobs = 0
    const day1Tree = renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: MarketInsights,
          props: {
            state: {
              config: { goal: '北京产品运营', sendToModel: false },
              evidence: [],
              resumes: [],
              opportunities: [],
              activeOperations: [],
              marketRadar: {
                loading: false,
                basisResume: null,
                target: {
                  activeCount: 18,
                  jdCount: 18,
                  v3: {
                    meta: { evaluatedCount: 0, evaluatedD2: 0, totalOpenCount: 18, jdCount: 18, hasResume: false, resumeTooShort: false, pendingEvidenceCount: 0 },
                    pulse: { openCount: 18, evaluatedCount: 0, unscreenedCount: 18, totalCompanies: 4, isDay1SeedOnly: true, postSeed7dSeries: [], postSeedNew7d: 0, stale14dCount: 0, topCount: 0, goodCount: 0, fitCount: 0, missingProofCount: 0, levelGapCount: 0 },
                    hasShareableEvidence: false,
                    companyFit: {
                      items: [
                        { company: 'SeedCo', openNow: 6, evaluatedCount: 0, topCount: 0, goodCount: 0, fitCount: 0, openedPostSeed7d: 0, opened28d: 0, closed28d: null, stale14dCount: 0, trend: 'seed', fitJobIds: [], allJobIds: ['s1'] },
                      ],
                      totalCompanies: 4,
                      hasEvaluated: false,
                      maxBarValue: 6,
                    },
                    cityFit: { items: [], totalCities: 0, hasCityFilter: false, hasEvaluated: false, maxBarValue: 1, offTargetHighlight: null },
                    skillBars: {
                      items: [
                        { id: 'user_growth', label: '用户增长', count: 10, pct: 56, coverage: 'gap', deltaPct: null, trend: 'steady', highSeniorPull: false, jobIds: ['s1'] },
                      ],
                      maxCount: 10,
                    },
                    resumeHighlights: { hasResume: false, resumeTooShort: false, matchedEvalCount: 0, staleEvalCount: 0, topLines: [{ id: 'l1', text: '不应该显示', jobCount: 3, jobIds: [] }], unusedCount: 0, unusedLines: [] },
                    nextAction: { kind: 'need_eval', evaluatedCount: 0, jdCount: 18, staleOnly: false },
                  },
                },
                all: { activeCount: 18, jdCount: 18 },
              },
            },
            act: noopAct,
            busy: '',
            onExploreJobs: () => {},
            onOpenJobs: () => { day1OpenedJobs += 1 },
            onOpenResume: () => {},
            onResumeWithPrompt: () => {},
            onStartSession: () => {},
            onSources: () => {},
          },
        },
      },
    })
    assert.equal(findAll(day1Tree, n => n.props?.className === 'ca-ins-day1-banner').length, 1, 'Day-1 renders honest 2-part banner')
    assert.equal(findAll(day1Tree, n => n.props?.className === 'ca-ins-dock-metrics').length, 0, 'Day-1 hides 3-cell metric strip')
    assert.equal(findAll(day1Tree, n => n.props?.className === 'ca-ins-sparkline').length, 0, 'Day-1 hides sparkline')
    assert.equal(findAll(day1Tree, n => String(n.props?.className || '').includes('ca-ins-resume-card')).length, 0, 'Band 4 hidden on Day 1')
    const day1Json = JSON.stringify(day1Tree)
    assert.equal(day1Json.includes('首批收录') || day1Json.includes('Initial batch'), true)
    assert.equal(day1Json.includes('尚未评估匹配度') || day1Json.includes('Not screened yet'), true)
    assert.equal(day1Json.includes('现在就能投') || day1Json.includes('Ready to Apply'), false)
    assert.equal(day1Json.includes('你做过·未写入') || day1Json.includes('Done at work · Not on resume'), false, 'Work-only legend hidden when no shareable evidence')
    const screenFirstBtn = findAll(day1Tree, n => n.type === 'Button' && (n.props?.children === '先帮你筛一遍' || n.props?.children === 'Screen roles first'))[0]
    assert.ok(screenFirstBtn)
    screenFirstBtn.props.onClick()
    assert.equal(day1OpenedJobs, 1)

    let openedResumeId = ''
    let routedSourcesTarget = ''
    let startedPayload = null
    let exploredFilters = []
    let actCalls = []
    ReactShim.__reset()
    const buildMatureProps = sendToModel => ({
      state: {
        config: { goal: '上海 / 北京产品运营', careerLevel: '资深', sendToModel, mode: 'search', boards: [{ provider: 'greenhouse', slug: 'acme' }] },
        resumes: [{ id: 'r1', title: '产品运营简历', status: 'approved', text: '负责核心业务留存体系建设' }],
        evidence: [
          { id: 'ev-approved', sourceId: 'src-shareable', title: '留存分析项目', text: 'SQL 数据分析留存体系', status: 'approved', shareable: true },
          { id: 'ev-private', sourceId: 'src-private', title: '内部未公开记录', text: 'SQL 数据分析', status: 'approved', shareable: false },
          { id: 'ev-pending', sourceId: 'src-pending', title: '待确认记录', text: '用户增长', status: 'pending', shareable: true },
        ],
        opportunities: [
          { id: '1', company: 'Acme', title: '高级产品运营' },
          { id: '2', company: 'StaleCo', title: '增长运营' },
          { id: '3', company: 'ChurnCo', title: '商业化运营' },
        ],
        activeOperations: [],
        marketRadar: {
          loading: false,
          basisResume: { id: 'r1', title: '产品运营简历' },
          reports: {
            target: {
              generatedAt: '2026-12-03T06:30:00Z',
              headline: 'AI 市场研判：高匹配岗集中于增长与数据分析方向',
              marketSummary: 'Acme 等 4 家关注公司近期连续释放岗位，资深岗位更看重实验与转化指标。',
              personalAlignment: {
                verdict: '你已覆盖用户增长基本盘，优先将工作里的留存分析项目补入简历。',
                strengths: [],
                hiddenGems: [],
                gaps: [],
              },
              hotTrends: [],
              requirementProfile: { baseline: [], differentiators: [], emerging: [] },
            },
          },
          target: {
            activeCount: 40,
            verifiedCount: 28,
            candidateCount: 12,
            jdCount: 36,
            roleClusters: [{ id: 'growth', label: '增长运营', shortLabel: '增长', count: 14, jobIds: ['1'] }],
            companyTrackMatrix: {
              companies: [{ company: 'Acme', count: 6, new7d: 2 }, { company: 'SteadyCo', count: 5, new7d: 1 }],
              tracks: [{ id: 'growth', label: '增长运营', shortLabel: '增长', count: 14 }, { id: 'biz', label: '商业化', shortLabel: '商业化', count: 8 }],
              cells: [[{ count: 4, new7d: 2, jobIds: ['1'] }, { count: 2, new7d: 0, jobIds: ['1'] }], [{ count: 3, new7d: 1, jobIds: ['1'] }, { count: 2, new7d: 0, jobIds: ['1'] }]],
              maxCell: 4,
            },
            v3: {
              meta: { evaluatedCount: 28, evaluatedD2: 20, totalOpenCount: 40, jdCount: 36, hasResume: true, resumeTooShort: false, pendingEvidenceCount: 0, lastEvaluatedAt: '2026-12-03T06:29:00Z' },
              trendSeries: [
                { dateKey: '2026-12-02', label: '12-02', openCount: 38, newCount: 2, closedCount: null, isSeedDay: false },
                { dateKey: '2026-12-03', label: '12-03', openCount: 40, newCount: 3, closedCount: null, isSeedDay: false },
              ],
              trendMeta: { observedDays: 2, hasTrend: false, canShowClosed: false, postSeedNew7d: 5, topCluster: { id: 'growth', label: '增长运营', count: 14, jobIds: ['1'] } },
              pulse: {
                openCount: 40,
                evaluatedCount: 28,
                unscreenedCount: 12,
                totalCompanies: 8,
                isDay1SeedOnly: false,
                postSeed7dSeries: [0, 1, 2, 1, 3, 2, 4],
                openedPostSeed7d: 5,
                openedPostSeed7dIds: ['1', '4'],
                newFit7dCount: 1,
                newFit7dIds: ['1'],
                stale14dCount: 7,
                stale14dIds: ['2'],
                topCount: 10,
                goodCount: 6,
                fitCount: 16,
                fitIds: ['1', '2'],
                missingProofCount: 5,
                missingProofIds: ['2'],
                levelGapCount: 6,
                levelGapIds: ['3'],
                levelGapRatio: 0.25,
              },
              hasShareableEvidence: true,
              companyFit: {
                items: [
                  { company: 'Acme', sampleUrl: 'https://acme.example/jobs/1', openNow: 6, evaluatedCount: 5, topCount: 4, goodCount: 1, fitCount: 5, openedPostSeed7d: 2, opened28d: 3, closed28d: null, stale14dCount: 0, trend: 'expanding', lowSample: false, fitJobIds: ['1'], allJobIds: ['1'] },
                  { company: 'SteadyCo', openNow: 5, evaluatedCount: 5, topCount: 2, goodCount: 2, fitCount: 4, openedPostSeed7d: 1, opened28d: 2, closed28d: null, stale14dCount: 0, trend: 'steady', lowSample: false, fitJobIds: ['1'], allJobIds: ['1'] },
                  { company: 'StaleCo', openNow: 4, evaluatedCount: 4, topCount: 0, goodCount: 1, fitCount: 1, openedPostSeed7d: 0, opened28d: 0, closed28d: null, stale14dCount: 4, trend: 'stale', lowSample: false, fitJobIds: ['2'], allJobIds: ['2'] },
                  { company: 'ChurnCo', openNow: 5, evaluatedCount: 5, topCount: 1, goodCount: 1, fitCount: 2, openedPostSeed7d: 3, opened28d: 6, closed28d: 4, stale14dCount: 0, trend: 'churning', lowSample: false, fitJobIds: ['3'], allJobIds: ['3'] },
                  { company: 'SurgeCo', openNow: 4, evaluatedCount: 4, topCount: 0, goodCount: 0, fitCount: 0, openedPostSeed7d: 3, opened28d: 3, closed28d: null, stale14dCount: 0, trend: 'expanding', lowSample: false, fitJobIds: [], allJobIds: ['4'] },
                  { company: 'PeerCo1', openNow: 3, evaluatedCount: 3, topCount: 1, goodCount: 1, fitCount: 2, openedPostSeed7d: 1, opened28d: 1, closed28d: null, stale14dCount: 0, trend: 'steady', lowSample: true, fitJobIds: ['1'], allJobIds: ['1'] },
                ],
                totalCompanies: 7,
                hasEvaluated: true,
                maxBarValue: 5,
              },
              cityFit: {
                items: [
                  { id: 'beijing', label: '北京', addToken: '北京', isTarget: true, openNow: 18, evaluatedCount: 14, topCount: 5, goodCount: 3, fitCount: 8, marginalAddCount: 0, fitJobIds: ['1'], allJobIds: ['1'] },
                  { id: 'hangzhou', label: '杭州', addToken: '杭州', isTarget: false, openNow: 12, evaluatedCount: 10, topCount: 4, goodCount: 2, fitCount: 6, marginalAddCount: 2, marginalAddIds: ['2'], fitJobIds: ['2'], allJobIds: ['2'] },
                ],
                totalCities: 2,
                hasCityFilter: true,
                hasEvaluated: true,
                maxBarValue: 8,
                offTargetHighlight: { id: 'hangzhou', label: '杭州', addToken: '杭州', isTarget: false, openNow: 12, fitCount: 6, marginalAddCount: 2, marginalAddIds: ['2'], fitJobIds: ['2'], allJobIds: ['2'] },
              },
              skillBars: {
                items: [
                  { id: 'user_growth', label: '用户增长', count: 22, pct: 61, coverage: 'covered', evidenceTitle: '', deltaPct: null, trend: 'steady', highSeniorPull: false, jobIds: ['1'] },
                  { id: 'sql_bi', label: 'SQL 数据分析', count: 18, pct: 50, coverage: 'in_work_only', evidenceTitle: '留存分析项目', deltaPct: 8, trend: 'rising', highSeniorPull: true, jobIds: ['2'] },
                  { id: 'ab_testing', label: 'A/B 实验', count: 12, pct: 33, coverage: 'gap', evidenceTitle: '', deltaPct: -5, trend: 'cooling', highSeniorPull: false, jobIds: ['3'] },
                  { id: 'funnel_ops', label: '漏斗转化', count: 8, pct: 22, coverage: 'gap', evidenceTitle: '', deltaPct: 0, trend: 'steady', highSeniorPull: false, jobIds: ['1'] },
                ],
                maxCount: 22,
              },
              skillQuadrant: {
                sufficient: true,
                items: [
                  { id: 'user_growth', label: '用户增长', shortLabel: '用户增长', count: 22, pct: 61, seniorPct: 35, companyCount: 4, coverage: 'covered', isOrGroup: false, evidenceTitle: '', sampleQuotes: [{ company: 'Acme', title: '高级产品运营', quote: '负责核心业务用户增长策略落地', jobId: '1' }], highSeniorPull: false, jobIds: ['1'] },
                  { id: 'sql_bi', label: 'SQL 数据分析', shortLabel: 'SQL', count: 18, pct: 50, seniorPct: 68, companyCount: 3, coverage: 'in_work_only', isOrGroup: false, evidenceTitle: '留存分析项目', sampleQuotes: [], highSeniorPull: true, jobIds: ['2'] },
                  { id: 'ab_testing', label: 'A/B 实验', shortLabel: 'A/B 实验', count: 12, pct: 33, seniorPct: 40, companyCount: 3, coverage: 'gap', isOrGroup: false, evidenceTitle: '', sampleQuotes: [], highSeniorPull: false, jobIds: ['3'] },
                ],
              },
              resumeHighlights: {
                hasResume: true,
                resumeTooShort: false,
                matchedEvalCount: 20,
                staleEvalCount: 0,
                topLines: [{ id: 'rl1', text: '主导核心留存体系改版，次月留存提升 8%', jobCount: 14, jobIds: ['1'], sampleJobs: [{ id: '1', company: 'Acme', title: '高级产品运营', jdQuote: '具备大型商业化产品核心指标留存优化经验' }] }],
                unusedCount: 1,
                unusedLines: [{ id: 'rl2', text: '负责日常周报与部门行政协调' }],
              },
              nextAction: { kind: 'ready_to_apply', readyCount: 16, jobIds: ['1', '2'] },
            },
          },
          all: { activeCount: 55, jdCount: 50 },
        },
      },
      act: async (action, args) => { actCalls.push({ action, args }); return { ok: true } },
      busy: '',
      onExploreJobs: filter => { exploredFilters.push(filter) },
      onOpenJobs: () => {},
      onOpenResume: id => { openedResumeId = id || '' },
      onResumeWithPrompt: () => {},
      onStartSession: payload => { startedPayload = payload },
      onSources: target => { routedSourcesTarget = target },
    })

    const lockedTree = renderTree({ type: I18nProvider, props: { children: { type: MarketInsights, props: buildMatureProps(false) } } })
    assert.equal(findAll(lockedTree, n => n.props?.className === 'ca-ins-funnel').length, 0, 'Retired funnel removed')
    assert.equal(findAll(lockedTree, n => String(n.props?.className || '').includes('ca-ins-strategy-card')).length, 0, 'Retired 3-tab AI essay card removed')
    assert.equal(findAll(lockedTree, n => n.props?.className === 'ca-ins-dock-metrics').length, 1, 'Band 1 mineral dock metrics rendered')
    assert.equal(findAll(lockedTree, n => n.props?.className === 'ca-ins-sparkline').length, 1, 'Day-30 sparkline rendered')
    assert.equal(findAll(lockedTree, n => n.type === 'section' && String(n.props?.className || '').includes('ca-ins-dock-footer')).length, 0, 'ready_to_apply omits duplicate bottom card because featured Ready tile is primary CTA')
    assert.equal(findAll(lockedTree, n => n.props?.className === 'ca-ins-charts-grid').length, 1, 'Band 3 grid rendered')
    assert.equal(findAll(lockedTree, n => String(n.props?.className || '').includes('ca-ins-resume-card')).length, 0, 'Retired Band 4 resume highlights card removed')

    // Non-ready_to_apply nextAction (e.g. work_gem) renders seamlessly inside .ca-ins-dock-footer
    ReactShim.__reset()
    const workGemProps = buildMatureProps(true)
    workGemProps.state.marketRadar.target.v3.nextAction = {
      kind: 'work_gem',
      skillLabel: 'SQL 数据分析',
      jobCount: 18,
      evidenceTitle: '留存分析项目',
      jobIds: ['2'],
    }
    const workGemTree = renderTree({ type: I18nProvider, props: { children: { type: MarketInsights, props: workGemProps } } })
    assert.equal(findAll(workGemTree, n => n.type === 'section' && String(n.props?.className || '').includes('ca-ins-dock-footer')).length, 1, 'Non-ready nextAction renders integrated dock footer')

    // Refresh data with sendToModel=false runs local board patrol (NEVER market-insight LLM synthesis)
    const refreshBtn = findAll(lockedTree, n => n.type === 'Button' && (n.props?.children === '刷新数据' || n.props?.children === 'Refresh'))[0]
    assert.ok(refreshBtn, 'Refresh button rendered')
    await refreshBtn.props.onClick()
    assert.equal(actCalls.some(c => c.action === 'market-insight'), false, 'Refresh must NEVER invoke market-insight LLM')
    assert.deepEqual(actCalls[0], { action: 'run', args: { scope: 'boards' } })

    const lockedCtas = findAll(lockedTree, n => n.props?.['data-locked'] === 'true')
    assert.ok(lockedCtas.length >= 4, 'Insights->Chat CTAs render muted/locked when sendToModel=false')
    lockedCtas[0].props.onClick()
    assert.equal(routedSourcesTarget, 'model', 'Locked Chat CTA routes to onSources("model")')
    assert.equal(startedPayload, null, 'Locked Chat CTA never calls onStartSession')

    // Sources opened with focusSection="model" exposes an explicit Switch for sendToModel inside AutoAnalysisModelCard
    ReactShim.__reset()
    const sourceActions = []
    const sourcesTree = renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: Sources,
          props: {
            state: {
              profileKey: 'smoke-profile',
              mode: 'off',
              config: { mode: 'off', sendToModel: false, autoJobIntel: false, boards: [], sources: [] },
              recordings: { sources: [] },
            },
            act: async (action, payload) => { sourceActions.push({ action, payload }); return { ok: true } },
            busy: '',
            focusSection: 'model',
            onClose: () => {},
          },
        },
      },
    })
    const modelCard = findAll(sourcesTree, n => n.props?.['data-surface'] === 'analysis-model-setting')[0]
    assert.ok(modelCard, 'AutoAnalysisModelCard must render')
    assert.match(String(modelCard.props?.className || ''), /is-spotlight/)
    const shareSwitch = findAll(modelCard, n => n.type === 'Switch')[0]
    assert.ok(shareSwitch, 'AutoAnalysisModelCard must include explicit Switch for model data sharing')
    assert.equal(shareSwitch.props.checked, false)
    await shareSwitch.props.onChange(true)
    assert.deepEqual(sourceActions[0], {
      action: 'configure',
      payload: { config: { sendToModel: true, watchSessions: false, autoJobIntel: false } },
    })

    ReactShim.__reset()
    const insTree = renderTree({ type: I18nProvider, props: { children: { type: MarketInsights, props: buildMatureProps(true) } } })
    const new7dBtn = findAll(insTree, n => n.type === 'button' && n.props?.className === 'ca-ins-pulse-pill')[0]
    assert.ok(new7dBtn)
    new7dBtn.props.onClick()
    assert.deepEqual(exploredFilters.at(-1)?.ids, ['1', '4'], '+N new pill must jump to openedPostSeed7dIds, not fit subset')
    const staleBtn = findAll(insTree, n => n.type === 'button' && n.props?.className === 'ca-ins-pulse-muted-btn')[0]
    assert.ok(staleBtn, 'Stale 14d count must be clickable when stale14dIds present')
    staleBtn.props.onClick()
    assert.deepEqual(exploredFilters.at(-1)?.ids, ['2'])
    assert.equal(findAll(insTree, n => n.props?.['data-locked'] === 'true').length, 0)
    assert.equal(findAll(insTree, n => typeof n.props?.className === 'string' && n.props.className.includes('ca-ins-help-anchor')).length, 1, 'Scope help tooltip anchor rendered')
    const helpPops = findAll(insTree, n => n.props?.role === 'tooltip' && String(n.props?.className || '').includes('ca-ins-help-pop'))
    assert.equal(helpPops.length, 1)
    assert.equal(JSON.stringify(helpPops[0]).includes('更新于') || JSON.stringify(helpPops[0]).includes('Updated'), false)
    const basisAnchors = findAll(insTree, n => typeof n.props?.className === 'string' && n.props.className.includes('ca-ins-basis-anchor'))
    assert.equal(basisAnchors.length, 1)
    const basisPops = findAll(basisAnchors[0], n => n.props?.role === 'tooltip' && String(n.props?.className || '').includes('ca-ins-basis-pop'))
    assert.equal(JSON.stringify(basisPops[0]).includes('更新于') || JSON.stringify(basisPops[0]).includes('Updated'), true)
    const basisChips = findAll(insTree, n => typeof n.props?.className === 'string' && n.props.className.includes('ca-ins-basis-chip'))
    assert.equal(basisChips[0].props['data-kind'], 'niuma-resume')
    assert.equal(basisChips[0].props.title, undefined)
    basisChips[0].props.onClick()
    assert.equal(openedResumeId, 'r1')

    const serializedIns = JSON.stringify(insTree)
    assert.equal(serializedIns.includes('已有AI研判') || serializedIns.includes('市场研判') || serializedIns.includes('Market Brief'), true, 'AI Brief renders inside dock')
    assert.equal(serializedIns.includes('待筛 12') || serializedIns.includes('12 pending'), true, 'Unscreened count explicitly displayed')
    assert.equal(serializedIns.includes('+5 新开') || serializedIns.includes('+5 new'), true)
    assert.equal(serializedIns.includes('7 岗两周未更新') || serializedIns.includes('7 unchanged 14d+'), true)
    assert.equal(findAll(insTree, n => n.props?.className === 'ca-ins-skill-senior-badge').length, 1, '资深岗更看重 gated strictly to highSeniorPull === true')
    assert.equal(serializedIns.includes('api/career-agent/logo?domain=acme.example'), true)
    assert.equal(serializedIns.includes('「杭州」可净增 2 个对口岗') || serializedIns.includes('Add 杭州 for +2 net matching roles'), true)
    assert.equal(serializedIns.includes('6 岗适合'), false, 'Off-target city row uses marginalAddCount (+2 净新增) instead of gross fitCount (6 岗适合)')
    assert.equal(serializedIns.includes('加入目标') || serializedIns.includes('Add to target'), true)
    assert.equal(serializedIns.includes('聊聊值不值得扩目标') || serializedIns.includes('Worth expanding goal?'), true)
    assert.equal(serializedIns.includes('评估职级与方向') || serializedIns.includes('Review level & track'), true)
    assert.equal(serializedIns.includes('+2 净新增') || serializedIns.includes('+2 net new'), true)
    assert.equal(serializedIns.includes('已确认 28 · 本地候选 12') || serializedIns.includes('28 verified · 12 candidates'), true)
    assert.equal(serializedIns.includes('{quote}') || serializedIns.includes('{city}') || serializedIns.includes('{count}'), false)

    // Clicking '聊聊值不值得扩目标' passes clean marginal text with NO file-looking JD attachments
    startedPayload = null
    const cityChatBtn = findAll(insTree, n => n.type === 'button' && String(n.props?.className || '').includes('ca-ins-city-chat-btn'))[0]
    assert.ok(cityChatBtn)
    cityChatBtn.props.onClick()
    assert.equal(startedPayload?.jobs, undefined, 'Macro city expansion prompt must not dump JD chips into composer')
    assert.match(startedPayload?.prompt || '', /净新增 2 个|2 net new/)

    // Company CTAs appear ONLY on anomalous rows (StaleCo + ChurnCo + SurgeCo = 3 buttons, never on Acme/SteadyCo/PeerCo)
    const companyCtas = findAll(insTree, n => n.type === 'button' && String(n.props?.className || '').includes('ca-ins-company-cta'))
    assert.equal(companyCtas.length, 3, 'Company Chat CTAs gated strictly to anomalous rows')
    assert.equal(findAll(insTree, n => String(n.props?.className || '').split(/\s+/).includes('ca-ins-company-row')).length, 6, 'Top 6 companies shown before expand')
    assert.equal(serializedIns.includes('近 7 天新收录多') || serializedIns.includes('High recent additions'), true, 'Server trend=expanding maps to active badge')
    assert.equal(serializedIns.includes('两周未见更新') || serializedIns.includes('Unchanged 14d+'), true)
    assert.equal(serializedIns.includes('查上新还是旧岗') || serializedIns.includes('New or stale roles?'), true)
    assert.equal(serializedIns.includes('近期调整频繁') || serializedIns.includes('Frequent turnover'), true)
    assert.equal(serializedIns.includes('查扩招还是换人') || serializedIns.includes('Growth or backfill?'), true)
    assert.equal(serializedIns.includes('排查为什么不匹配') || serializedIns.includes('Check why 0 fit'), true)
    companyCtas[2].props.onClick()
    assert.doesNotMatch(startedPayload.prompt, /两周未更新|aged\/mismatched/, 'surge_no_fit prompt must not mention aged listings')

    // Adding Hangzhou uses atomic targetCityAdd (NOT overwriting goal or full array)
    actCalls = []
    const addCityBtn = findAll(insTree, n => n.type === 'Button' && (n.props?.children === '加入目标' || n.props?.children === 'Add to target'))[0]
    assert.ok(addCityBtn)
    await addCityBtn.props.onClick()
    assert.deepEqual(actCalls[0], { action: 'configure', args: { config: { targetCityAdd: '杭州' } } }, 'City add must dispatch atomic targetCityAdd')

    // City added via targetCities renders clear 已加目标 badge alongside 移出 action
    ReactShim.__reset()
    const addedCityProps = buildMatureProps(true)
    addedCityProps.state.config.targetCities = ['杭州']
    addedCityProps.state.marketRadar.target.v3.cityFit.items = [
      { id: 'beijing', label: '北京', addToken: '北京', isTarget: true, addedViaTargetCities: false, openNow: 18, evaluatedCount: 14, topCount: 5, goodCount: 3, fitCount: 8, fitJobIds: ['1'], allJobIds: ['1'] },
      { id: 'hangzhou', label: '杭州', addToken: '杭州', isTarget: true, addedViaTargetCities: true, openNow: 12, evaluatedCount: 10, topCount: 4, goodCount: 2, fitCount: 6, fitJobIds: ['2'], allJobIds: ['2'] },
    ]
    addedCityProps.state.marketRadar.target.v3.cityFit.offTargetHighlight = null
    const addedCityTree = renderTree({ type: I18nProvider, props: { children: { type: MarketInsights, props: addedCityProps } } })
    assert.equal(findAll(addedCityTree, n => n.props?.className === 'ca-ins-added-city-tag').length, 1, 'City added via targetCities shows clear badge')

    // Zero readyCount with non-empty fitIds disables Tile 2 jump and never falls back to fitIds
    ReactShim.__reset()
    exploredFilters = []
    let zeroOpenedJobs = 0
    const zeroReadyProps = buildMatureProps(true)
    zeroReadyProps.onOpenJobs = () => { zeroOpenedJobs += 1 }
    zeroReadyProps.state.marketRadar.target.v3.pulse.readyCount = 0
    zeroReadyProps.state.marketRadar.target.v3.pulse.readyTopCount = 0
    zeroReadyProps.state.marketRadar.target.v3.pulse.readyGoodCount = 0
    zeroReadyProps.state.marketRadar.target.v3.pulse.readyIds = []
    const zeroReadyTree = renderTree({ type: I18nProvider, props: { children: { type: MarketInsights, props: zeroReadyProps } } })
    const zeroReadyTile = findAll(zeroReadyTree, n => n.type === 'button' && String(n.props?.className || '').includes('is-featured'))[0]
    assert.equal(zeroReadyTile?.props?.disabled, true, 'Ready=0 featured tile must be disabled')
    zeroReadyTile?.props?.onClick?.()
    assert.equal(exploredFilters.length, 0, 'Clicking 0-ready tile must never open stretch/fit fallback IDs')
    assert.equal(zeroOpenedJobs, 0)

    // Company sort toggle is hidden when all companies are initial seed / fresh order matches fit order
    ReactShim.__reset()
    const noFreshProps = buildMatureProps(true)
    noFreshProps.state.marketRadar.target.v3.companyFit.items = noFreshProps.state.marketRadar.target.v3.companyFit.items.map(c => ({
      ...c, openedPostSeed7d: 0, opened28d: 0,
    }))
    const noFreshTree = renderTree({ type: I18nProvider, props: { children: { type: MarketInsights, props: noFreshProps } } })
    assert.equal(findAll(noFreshTree, n => n.props?.className === 'ca-ins-sort-pills').length, 1, 'Heatmap/List toggle remains available while fresh sort pill stays hidden')

    // Recalibrate prompt localizes careerLevel ('ic' -> '在职进阶') and avoids '可投 0 岗' when evaluatedCount===0
    ReactShim.__reset()
    startedPayload = null
    const recalZeroProps = buildMatureProps(true)
    recalZeroProps.state.config.careerLevel = 'ic'
    recalZeroProps.state.marketRadar.target.v3.meta.evaluatedCount = 0
    recalZeroProps.state.marketRadar.target.v3.pulse.evaluatedCount = 0
    recalZeroProps.state.marketRadar.target.v3.pulse.readyCount = 0
    recalZeroProps.state.marketRadar.target.v3.pulse.fitCount = 0
    recalZeroProps.state.marketRadar.target.v3.pulse.levelGapCount = 0
    const recalZeroTree = renderTree({ type: I18nProvider, props: { children: { type: MarketInsights, props: recalZeroProps } } })
    const recalBtn = findAll(recalZeroTree, n => String(n.props?.className || '').includes('ca-ins-recalibrate-btn'))[0]
    assert.ok(recalBtn)
    recalBtn.props.onClick()
    assert.equal(startedPayload.prompt.includes('期望职级：在职进阶') || startedPayload.prompt.includes('level: Mid IC'), true, 'careerLevel enum must be localized')
    assert.equal(startedPayload.prompt.includes('可投 0 岗'), false, 'Unevaluated state must NOT claim 0 ready jobs')
    assert.equal(startedPayload.prompt.includes('0 个对口岗卡在'), false, 'Zero level-gap must NOT be printed')

    // Skill Quadrant detail strip selects actionable in_work_only skill and enforces shareable sourceIds
    const skillDetail = findAll(insTree, n => n.props?.className === 'ca-ins-skill-detail')[0]
    assert.ok(skillDetail, 'Quadrant renders actionable detail panel for selected skill')
    const weaveSkillBtn = findAll(skillDetail, n => String(n.props?.className || '').includes('ca-ins-skill-cta'))[0]
    assert.ok(weaveSkillBtn, 'Shareable in_work_only skill detail renders [写进简历]')
    weaveSkillBtn.props.onClick()
    assert.ok(startedPayload && typeof startedPayload.prompt === 'string', 'Structured handoff dispatched')
    assert.equal(startedPayload.resume?.id, 'r1')
    assert.deepEqual(startedPayload.jobs?.map(j => j.id), ['2'])
    assert.deepEqual(startedPayload.sourceIds, ['src-shareable'], 'Only approved+shareable evidence sourceIds pass through')

    // Wrapped { report: { headline, ... } } shape from live host + granted=false evidence isolation in MarketInsights
    ReactShim.__reset()
    const wrappedProps = buildMatureProps(true)
    wrappedProps.state.evidence = wrappedProps.state.evidence.map(e => (e.id === 'e-share' ? { ...e, granted: false } : e))
    wrappedProps.state.marketRadar.target.reports = undefined
    wrappedProps.state.marketRadar.reports = {
      target: {
        generatedAt: '2026-12-04T15:00:00Z',
        report: {
          headline: 'Wrapped Report Headline Visible',
          marketSummary: 'Live host wrapper test',
          personalAlignment: { verdict: 'Wrapped verdict' },
          hotTrends: [],
        },
      },
    }
    const wrappedTree = renderTree({ type: I18nProvider, props: { children: { type: MarketInsights, props: wrappedProps } } })
    assert.equal(JSON.stringify(wrappedTree).includes('Wrapped Report Headline Visible'), true, 'MarketInsights must unwrap host { report } envelope')
    const wrappedDetail = findAll(wrappedTree, n => n.props?.className === 'ca-ins-skill-detail')[0]
    const leakedWeaveBtn = wrappedDetail ? findAll(wrappedDetail, n => String(n.props?.className || '').includes('ca-ins-skill-cta') && String(n.props?.children || '').includes('写进简历')) : []
    assert.equal(leakedWeaveBtn.length, 0, 'Evidence with granted=false must never expose weave CTA')

    // Band 4 hidden when staleEvalCount > 0 and matchedEvalCount < 5
    ReactShim.__reset()
    const staleBand4Props = buildMatureProps(true)
    staleBand4Props.state.marketRadar.target.v3.resumeHighlights.staleEvalCount = 3
    staleBand4Props.state.marketRadar.target.v3.resumeHighlights.matchedEvalCount = 2
    const staleTree = renderTree({ type: I18nProvider, props: { children: { type: MarketInsights, props: staleBand4Props } } })
    assert.equal(findAll(staleTree, n => String(n.props?.className || '').includes('ca-ins-resume-card')).length, 0, 'Band 4 hidden when evals are stale and <5 matched')

    // 10. JobCard renders exact 5-slot subgrid structure, salary pill, fact chips, and symmetrical footer action
    ReactShim.__reset()
    const clock = t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 6, 4))
    const jcTree = renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: JobCard,
          props: {
            item: {
              id: 'jc-1',
              company: 'ByteDance',
              title: 'Infra',
              publishedAt: '2026-12-03',
              location: '杭州',
              stage: 'interview_confirmed',
              receipts: [{ id: 'rc-1', type: 'interview_confirmed', round: '二面', occurredAt: '2026-12-03T10:00:00Z', startsAt: '2026-12-04T07:00:00Z' }],
              match: {
                zone: 'rubric_v2',
                tier: 'top',
                reason: '方向匹配核心系统调度需求',
                caution: '工作地杭州，不在目标城市内',
                rubric: { D: 2, E: 2, L: 2 },
                factSignals: [{ key: 'location', kind: 'caution', label: '地点偏好', detail: '地点在 杭州' }],
              },
              jobNote: { slots: { comp: { text: '35k×15', source: 'chat' }, place: { text: '杭州', source: 'chat' } }, body: '' },
            },
            config: { timezone: 'Asia/Shanghai' },
            personalSync: {},
            act: noopAct,
            onSelect: () => {},
          },
        },
      },
    })
    const cardArticle = findAll(jcTree, n => n.type === 'article' && String(n.props?.className || '').includes('ca-job-card'))[0]
    const checkPublication = (article, exactDay = '2026-12-03') => {
      assert.equal(article.type, 'article')
      assert.equal(article.props.children.length, 5, 'JobCard must preserve the five subgrid slots')
      checkCardAvatar(article)
      const [eyebrow, title, summary, facts] = article.props.children
      assert.equal(summary.props.className, 'ca-jc-summary')
      assert.doesNotMatch(JSON.stringify(summary), /发布于|Published |2026-12-03/)
      const [stamp] = publicationNodes(eyebrow)
      assert.deepEqual(findAll(article, n => n.type === 'time'), [stamp])
      assert.equal(stamp.props.dateTime, exactDay)
      assert.ok(['发布于 ' + exactDay, 'Published ' + exactDay].includes(stamp.props.title))
      assert.equal(stamp.props['aria-label'], stamp.props.title)
      const [open] = findAll(title, n => n.props?.className === 'ca-job-card-open')
      assert.ok(stamp.props.id)
      assert.equal(open.props['aria-describedby'], stamp.props.id)
      assert.equal(findAll(facts, n => n.type === 'time').length, 0)
      return stamp.props.children
    }
    for (const text of ['ByteDance', '杭州']) {
      assert.ok(findAll(cardArticle.props.children[0], n => n.props?.children === text).length)
    }
    assert.match(checkPublication(cardArticle), /^(3天前发布|Posted 3d ago)$/)
    assert.equal(findAll(cardArticle.props.children[2], n => n.props?.className === 'ca-job-latest').length, 1)
    const jcJson = JSON.stringify(jcTree)
    assert.equal(jcJson.includes('35k×15'), true)
    assert.equal(jcJson.includes('ca-jc-note-dot'), true)
    assert.equal(jcJson.includes('ca-jc-summary'), true)
    assert.equal(jcJson.includes('ca-jc-facts'), true)
    assert.equal(jcJson.includes('ca-jc-footer'), true)
    assert.equal(jcJson.includes('记进展') || jcJson.includes('Update'), true)

    const renderDiscoveryCard = (overrides, props = {}) => renderTree({
      type: I18nProvider, props: { children: { type: JobCard, props: {
        item: { id: 'discovery', title: 'Engineer', provider: 'manual', publishedAt: '2026-12-02T18:00:00Z', ...overrides },
        config: { timezone: 'Asia/Shanghai' }, act: noopAct, ...props,
      } } },
    })
    for (const fields of [{ reason: '技术方向匹配' }, { caution: '需要出差' }, { tier: 'top' }]) {
      const article = renderDiscoveryCard({ match: { zone: 'rubric_v2', mode: 'llm', ...fields } })
      checkPublication(article)
      const reason = findAll(article.props.children[2], n => n.props?.className === 'ca-jc-reason-text')[0]
      assert.equal(typeof reason.props.children, 'string')
      assert.ok(reason.props.children)
      if (fields.reason || fields.caution) assert.equal(reason.props.children, fields.reason || fields.caution)
    }
    const aiCard = renderDiscoveryCard({}, { aiReason: '推荐理由' })
    checkPublication(aiCard)
    const aiSummary = aiCard.props.children[2].props.children
    assert.equal(aiSummary.props.children[0].props.className, 'ca-job-ai-mark')
    assert.equal(aiSummary.props.children[1].props.children, '推荐理由')
    let checkedId
    const unassessed = renderDiscoveryCard({}, { onRecheckMatch: item => { checkedId = item.id } })
    checkPublication(unassessed)
    const [message, checkButton] = unassessed.props.children[2].props.children.props.children
    assert.match(message.props.children, /还没帮你看过这个岗位|Not reviewed yet/)
    assert.equal(checkButton.type, 'button')
    checkButton.props.onClick({ stopPropagation() {} })
    assert.equal(checkedId, 'discovery')
    assert.match(checkPublication(renderDiscoveryCard({ publishedAt: '2026-12-06' }), '2026-12-06'), /^(今天发布|Posted today)$/)
    for (const publishedAt of [undefined, '2026-02-30']) {
      const undated = renderDiscoveryCard({ publishedAt })
      assert.equal(undated.props.children.length, 5)
      checkCardAvatar(undated)
      assert.equal(publicationNodes(undated).length, 0)
      assert.equal(findAll(undated, n => n.props?.['aria-describedby']).length, 0)
      assert.match(JSON.stringify(undated.props.children[2]), /还没帮你看过这个岗位|Not reviewed yet/)
    }
    // A date should not create a facts row when the source has no label.
    const provider = ReactShim.__withFrame('date-only', () => I18nProvider({ children: {
      type: JobCard, props: { item: { id: 'date-only', publishedAt: '2026-12-03' }, config: { timezone: 'Asia/Shanghai' }, act: noopAct },
    } }))
    const tr = provider.props.value
    provider.props.value = { ...tr, t: (key, params) => key === 'provider.manual' ? '' : tr.t(key, params) }
    const dateOnly = renderTree(provider)
    checkPublication(dateOnly)
    assert.equal(dateOnly.props.children[3].props['aria-hidden'], 'true')
    assert.equal(findAll(dateOnly.props.children[3], n => n.props?.className?.includes('ca-jc-fact-chip')).length, 0)

    const detailDates = publishedAt => {
      ReactShim.__reset()
      const detail = renderTree({ type: I18nProvider, props: { children: {
        type: JobDetailSheet, props: {
          job: { id: 'detail', title: 'Engineer', provider: 'manual', publishedAt },
          state: { config: { timezone: 'Asia/Shanghai' } }, act: noopAct,
        },
      } } })
      const dates = findAll(detail, n => n.props?.className === 'ca-detail-publication')
      assert.equal(calendarLeaves(detail).length, dates.length)
      return dates
    }
    const [instant] = detailDates('2026-12-02T18:00:00Z')
    assert.equal(instant.type, 'time')
    assert.equal(instant.props.dateTime, '2026-12-02T18:00:00.000Z')
    const checkCalendar = (date, day, fresh) => {
      const leaves = calendarLeaves(date)
      assert.equal(leaves.length, 1)
      const [leaf] = leaves
      assert.equal(leaf.props['aria-hidden'], 'true', 'the calendar should not be read twice')
      assert.equal(leaf.props['data-fresh'], fresh)
      assert.match(leaf.props.children[0].props.children, /^(12月|Dec)$/)
      assert.equal(leaf.props.children[1].props.children, day)
    }
    checkCalendar(instant, 3, true)
    const display = node => findAll(node, n => n.props?.className === 'ca-publication-exact')[0].props.children
    assert.match(display(instant)[0], /2026年12月3日|December 3, 2026/)
    assert.equal(display(instant)[1].props.children, '02:00 (Asia/Shanghai)')
    const [dayOnly] = detailDates('2026-12-03')
    assert.equal(dayOnly.props.dateTime, '2026-12-03')
    assert.equal(display(dayOnly)[0], display(instant)[0])
    assert.equal(display(dayOnly)[1], false, 'date-only sources must not imply midnight')
    checkCalendar(dayOnly, 3, true)
    for (const [day, fresh] of [[6, true], [5, true], [4, true], [2, false], [7, true], [8, false]]) {
      const [date] = detailDates('2026-12-0' + day)
      checkCalendar(date, day, fresh)
    }
    assert.equal(detailDates(undefined).length, 0)
    assert.equal(detailDates('2026-02-30').length, 0)
    clock.mock.restore()

    ReactShim.__reset()
    const jnTree = renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: JobNotesSection,
          props: {
            job: {
              id: 'jc-1',
              jobNote: {
                slots: { comp: { text: '35k×15', source: 'chat', at: '2026-12-03T10:00:00Z', parsed: { currency: 'CNY', monthlyMin: 35000, months: 15 } } },
                body: '',
                log: [{ id: 'l1', slot: 'comp', prev: null, next: { text: '35k×15' } }],
                pendingSuggestions: {},
              },
            },
          },
        },
      },
    })
    const jnJson = JSON.stringify(jnTree)
    assert.equal(jnJson.includes('35k×15'), true)
    assert.equal(jnJson.includes('52.5') || jnJson.includes('525k'), true)
    assert.equal(jnJson.includes('ca-jd-notes-chip'), true)

    ReactShim.__reset()
    const futureIso = new Date(Date.now() + 86_400_000).toISOString()
    const jobsTopTree = renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: Jobs,
          props: {
            state: {
              config: { goal: 'AI Infra', boards: [], searchTerms: [] },
              opportunities: [{
                id: 'opp-sched',
                company: 'ByteDance',
                title: 'AI Infra',
                stage: 'interview_confirmed',
                receipts: [{ id: 'rc-1', type: 'interview_confirmed', round: '一面', occurredAt: new Date().toISOString(), startsAt: futureIso, endsAt: futureIso, source: 'manual', confirmed: true }],
              }],
              evidence: [],
              resumes: [],
              notifications: [],
              recordings: { interviews: [] },
              personalSync: { items: {} },
              intakes: [],
              activeOperations: [],
            },
            act: noopAct,
            busy: '',
            onOpenJob: () => {},
            onResume: () => {},
            onSources: () => {},
          },
        },
      },
    })
    const jobsTopJson = JSON.stringify(jobsTopTree)
    const followPos = jobsTopJson.indexOf('ca-followups')
    const modePos = jobsTopJson.indexOf('ca-jobs-mode-bar')
    assert.ok(followPos > 0 && modePos > followPos, 'FollowUps schedule must render above jobs-mode-bar at top')

    // Hide-saved toggle inside Jobs 'all' view filters out pinned jobs while preserving unpinned ones
    ReactShim.__reset()
    const jobsPinnedState = {
      profileKey: 'pk-hide-pinned',
      config: { goal: 'AI Infra', boards: [], searchTerms: [] },
      opportunities: [
        { id: 'pin-1', company: 'PinnedCo', title: 'Saved Role', feedback: { status: 'pinned' }, stage: 'discovered' },
        { id: 'norm-1', company: 'NormalCo', title: 'Unpinned Role', feedback: null, stage: 'discovered' },
      ],
      evidence: [],
      resumes: [],
      notifications: [],
      recordings: { interviews: [] },
      personalSync: { items: {} },
      intakes: [],
      activeOperations: [],
    }
    const renderHidePinnedJobs = () => renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: Jobs,
          props: {
            state: jobsPinnedState,
            act: noopAct,
            busy: '',
            onOpenJob: () => {},
            onResume: () => {},
            onSources: () => {},
          },
        },
      },
    })
    const beforeHideTree = renderHidePinnedJobs()
    assert.equal(JSON.stringify(beforeHideTree).includes('PinnedCo'), true, 'All view includes pinned jobs by default')
    const hidePinnedBtn = findAll(beforeHideTree, n => n.type === 'button' && String(n.props?.className || '').includes('ca-jobs-hide-pinned-btn'))[0]
    assert.ok(hidePinnedBtn, 'All view renders hide-saved toggle pill when pinned roles exist')
    hidePinnedBtn.props.onClick()
    const afterHideTree = renderHidePinnedJobs()
    assert.equal(JSON.stringify(afterHideTree).includes('PinnedCo'), false, 'Toggling hide-saved removes pinned jobs from All list')
    assert.equal(JSON.stringify(afterHideTree).includes('NormalCo'), true, 'Unpinned roles remain visible when hide-saved is active')

    // Target KPI tile passes verifiedIds+candidateIds to onExploreJobs instead of unfiltered onOpenJobs,
    // and city rows include proportional visual bars
    ReactShim.__reset()
    exploredFilters = []
    let unfilteredOpenCalls = 0
    const targetFilterProps = buildMatureProps(true)
    targetFilterProps.onOpenJobs = () => { unfilteredOpenCalls += 1 }
    targetFilterProps.state.marketRadar.target.verifiedIds = ['1', '2']
    targetFilterProps.state.marketRadar.target.candidateIds = ['3']
    const tfTree = renderTree({ type: I18nProvider, props: { children: { type: MarketInsights, props: targetFilterProps } } })
    const targetHitBtn = findAll(tfTree, n => n.type === 'button' && n.props?.className === 'ca-ins-dock-cell-hit')[0]
    assert.ok(targetHitBtn, 'Target KPI button must render')
    targetHitBtn.props.onClick()
    assert.equal(unfilteredOpenCalls, 0, 'Clicking target KPI tile must NOT call unfiltered onOpenJobs when target IDs exist')
    assert.deepEqual(exploredFilters.at(-1)?.ids, ['1', '2', '3'], 'Clicking target KPI tile must filter to verified+candidate target IDs')
    const cityBars = findAll(tfTree, n => typeof n.props?.className === 'string' && n.props.className.includes('ca-ins-bar-fill'))
    assert.ok(cityBars.length >= 1, 'City Distribution rows must render proportional horizontal visual bars')

    // Low-relevance (tier='skip') JobCard keeps caution chip clickable to toggle score breakdown popover without 13-char clipping
    ReactShim.__reset()
    const skipCardProps = {
      item: {
        id: 'skip-caution-1',
        company: '快手',
        title: '【快 Star】GPU 混部调度研发工程师',
        location: '北京',
        stage: 'discovered',
        match: {
          zone: 'rubric_v2',
          tier: 'skip',
          mode: 'llm',
          reason: '方向对口，但招聘限定的毕业届次明确不符。',
          caution: '岗位限定2027届，与社招背景明确不符',
          rubric: { D: 3, E: 2, L: 0 },
        },
      },
      config: {},
      personalSync: {},
      act: noopAct,
      onSelect: () => {},
    }
    const renderSkipCard = () => renderTree({ type: I18nProvider, props: { children: { type: JobCard, props: skipCardProps } } })
    assert.equal(publicationNodes(renderSkipCard()).length, 0)
    const skipTreeBefore = renderSkipCard()
    const cautionBtn = findAll(skipTreeBefore, n => n.type === 'button' && String(n.props?.className || '').includes('ca-jc-fact-chip'))[0]
    assert.ok(cautionBtn, 'Evaluated caution chip must render as clickable button')
    assert.equal(String(cautionBtn.props?.children || '').includes('与社招背景明确不符'), true, 'Caution text up to 26 chars should not clip prematurely at 13 chars')
    cautionBtn.props.onClick({ stopPropagation() {} })
    const skipTreeAfter = renderSkipCard()
    assert.equal(findAll(skipTreeAfter, n => n.type === 'article' && String(n.props?.className || '').includes('is-score-open')).length, 1, 'Clicking caution chip opens MatchScoreBadge popover')

    // LocalTemplatePaper keeps gallery preview thumbnails lazy (skeletons until stripOpen resolves previews)
    ReactShim.__reset()
    const paperTree = renderTree({
      type: I18nProvider,
      props: {
        children: {
          type: LocalTemplatePaper,
          props: {
            title: 'Test Resume',
            text: '# Test\n- Bullet',
            templates: [{ id: 'onyx', columns: 1, defaultAccent: '#18181b' }],
            template: 'onyx',
            onSelectTemplate: () => {},
          },
        },
      },
    })
    assert.equal(findAll(paperTree, n => n.type === 'img').length, 0, 'LocalTemplatePaper must not render broken <img> before template previews chunk resolves')
    assert.ok(findAll(paperTree, n => n.props?.className === 'ca-mini-paper-skeleton').length >= 1, 'LocalTemplatePaper renders skeleton placeholder inside .ca-strip-thumb before chunk resolves')
  } finally {
    for (const key of globalKeys) {
      if (savedDescriptors[key]) Object.defineProperty(globalThis, key, savedDescriptors[key])
      else delete globalThis[key]
    }
    await rm(tempDir, { recursive: true, force: true })
  }
})

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build as esbuild } from 'esbuild'

import { buildCuaCollectPrompt } from '../src/cua-prompt.mjs'
import { registerBrokerDshTools } from '../src/dsh-tools.mjs'
import {
  collectOpportunities,
  mergeListedSalary,
  normalizeOpportunity,
  sanitizeListedSalary,
  upsertOpportunity,
} from '../src/opportunities.mjs'
import { createHostInspector, extractSalaryHint } from '../src/host-inspector.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

test('CUA prompts instruct capturing visible listedSalary and strictly forbid guessing', () => {
  for (const locale of ['zh', 'en']) {
    for (const mode of ['hunt', 'current-page']) {
      const prompt = buildCuaCollectPrompt({
        locale,
        mode,
        platform: 'zhipin',
        company: mode === 'hunt' ? 'MiniMax' : '',
        searchTerms: ['Infra'],
        targetCount: 5,
      })
      assert.match(prompt, /listedSalary/)
      if (locale === 'zh') {
        assert.match(prompt, /BOSS直聘/)
        assert.match(prompt, /留空/)
        assert.match(prompt, /严禁猜测|估算/)
      } else {
        assert.match(prompt, /BOSS直聘|header salary bar/i)
        assert.match(prompt, /empty/i)
        assert.match(prompt, /NEVER guess|estimate/i)
      }
    }
  }
})

test('career_broker_import_opportunity sanitizes listedSalary and salary alias, supports both callbacks, and mentions only when non-empty', async () => {
  const stagedCalls = []
  const registered = new Map()
  const dispose = registerBrokerDshTools({
    ctx: {},
    optionalService: name => (name === 'tools' ? { register: t => { registered.set(t.name, t); return () => {} } } : null),
    exclusive: fn => fn(),
    stageOpportunities: async (items, meta) => {
      stagedCalls.push({ items, meta })
      return { count: items.length, staged: items }
    },
    registerAtsBoard: async () => ({ nextAction: 'continue_cua' }),
    store: {},
    ensureManualAuthorized: async () => {},
    publish: () => {},
  })

  try {
    const tool = registered.get('career_broker_import_opportunity')
    assert.ok(tool)
    assert.ok(tool.parameters.properties.listedSalary)
    assert.ok(tool.parameters.properties.salary)
    assert.ok(tool.parameters.properties.jobs.items.properties.listedSalary)
    assert.ok(tool.parameters.properties.jobs.items.properties.salary)

    const longSalary = `  30-50K·15薪\n\t\u0000\u001f${'x'.repeat(100)}  `
    const res1 = await tool.execute({
      jobs: [
        { company: 'CoA', title: 'RoleA', listedSalary: longSalary, salary: 'IGNORED' },
        { company: 'CoB', title: 'RoleB', salary: ' 25-40K\r\n·14薪\u0007 ' },
        { company: 'CoC', title: 'RoleC', listedSalary: '   \n\t  ' },
      ],
    })
    assert.equal(stagedCalls.length, 1)
    const [a, b, c] = stagedCalls[0].items
    assert.equal(a.listedSalary.length, 80)
    assert.equal(a.listedSalary.startsWith('30-50K·15薪 '), true)
    assert.equal(/[\r\n\t\u0000-\u001f\u007f]/u.test(a.listedSalary), false)
    assert.equal(a.salary, undefined)

    assert.equal(b.listedSalary, '25-40K ·14薪')
    assert.equal(b.salary, undefined)
    assert.equal(c.listedSalary, undefined)
    assert.match(res1, /已暂存 3 个岗位/)
    assert.match(res1, /平台标示薪资/)

    // When no item has listedSalary, response text MUST NOT mention salary
    const resEmpty = await tool.execute({
      company: 'CoD',
      title: 'RoleD',
      listedSalary: '',
    })
    assert.equal(stagedCalls[1].items[0].listedSalary, undefined)
    assert.match(resEmpty, /已暂存 1 个岗位/)
    assert.equal(resEmpty.includes('薪资'), false)
  } finally {
    dispose()
  }

  // Fallback addOpportunities callback support
  const addedCalls = []
  const reg2 = new Map()
  const dispose2 = registerBrokerDshTools({
    ctx: {},
    optionalService: name => (name === 'tools' ? { register: t => { reg2.set(t.name, t); return () => {} } } : null),
    exclusive: fn => fn(),
    addOpportunities: async items => {
      addedCalls.push(items)
      return { count: items.length }
    },
    store: {},
    publish: () => {},
  })
  try {
    const tool2 = reg2.get('career_broker_import_opportunity')
    const out2 = await tool2.execute({ company: 'CoE', title: 'RoleE', salary: '40-60K' })
    assert.equal(addedCalls.length, 1)
    assert.equal(addedCalls[0][0].listedSalary, '40-60K')
    assert.match(out2, /40-60K/)
  } finally {
    dispose2()
  }
})

test('opportunities.mjs preserves sanitized listedSalary, never overwrites non-empty on upsert, and stays separate from jobNotes.comp', async () => {
  assert.equal(sanitizeListedSalary('  30-50K\r\n·15薪\u0000 '), '30-50K ·15薪')
  assert.equal(sanitizeListedSalary(null), '')
  assert.equal(sanitizeListedSalary('x'.repeat(120)).length, 80)
  assert.equal(mergeListedSalary('30-50K·15薪', ''), '30-50K·15薪')
  assert.equal(mergeListedSalary('30-50K·15薪', '35-55K·16薪'), '35-55K·16薪')

  // Upsert preserves non-empty listedSalary when incoming is empty, and strips jobNotes/comp leakage
  let list = []
  const ins = upsertOpportunity(list, {
    id: 'manual:1',
    company: 'MiniMax',
    title: 'Infra',
    url: 'https://www.zhipin.com/job_detail/1.html',
    listedSalary: '30-50K·15薪',
    jobNotes: { slots: { comp: { text: '99k' } } },
    comp: { mine: '99k' },
  })
  list = ins.opportunities
  assert.equal(ins.updated, false)
  assert.equal(list[0].listedSalary, '30-50K·15薪')
  assert.equal(list[0].jobNotes, undefined)
  assert.equal(list[0].comp, undefined)

  const updEmpty = upsertOpportunity(list, {
    id: 'manual:1',
    company: 'MiniMax',
    title: 'Infra Senior',
    url: 'https://www.zhipin.com/job_detail/1.html',
    listedSalary: '   \n  ',
  })
  list = updEmpty.opportunities
  assert.equal(updEmpty.updated, true)
  assert.equal(list[0].title, 'Infra Senior')
  assert.equal(list[0].listedSalary, '30-50K·15薪', 'Empty incoming listedSalary must never overwrite existing non-empty listedSalary')

  const updNew = upsertOpportunity(list, {
    id: 'manual:1',
    company: 'MiniMax',
    title: 'Infra Staff',
    salary: '45-65K·16薪',
  })
  assert.equal(updNew.job.listedSalary, '45-65K·16薪')
  assert.equal(normalizeOpportunity({ company: 'X', title: 'Y', listedSalary: '' }).listedSalary, undefined)

  // Board normalization in collectOpportunities preserves optional listedSalary
  const gh = await collectOpportunities([{ provider: 'greenhouse', slug: 'acme', company: 'Acme' }], {
    now: () => '2026-12-04T00:00:00Z',
    fetchImpl: async () => Response.json({
      jobs: [
        { id: 101, title: 'Systems Eng', location: { name: 'Remote' }, content: '<p>Build systems</p>', listedSalary: '$180k–$220k\n' },
        { id: 102, title: 'PM', location: { name: 'Remote' }, content: '<p>Lead product</p>' },
      ],
    }),
  })
  assert.equal(gh.opportunities.find(o => o.externalId === '101')?.listedSalary, '$180k–$220k')
  assert.equal(gh.opportunities.find(o => o.externalId === '102')?.listedSalary, undefined)
})

test('host-inspector extractSalaryHint & snapshots prioritize listedSalary over jd regex and isolate personal comp', async () => {
  assert.equal(extractSalaryHint('薪资 20-25K', '30-50K·15薪'), '30-50K·15薪')
  assert.equal(extractSalaryHint('岗位提供 20-25K·14薪', '  \n '), '20-25K·14薪')
  assert.equal(extractSalaryHint('岗位无薪资信息', ''), '')

  const control = {
    config: { sendToModel: true },
    opportunities: [
      {
        id: 'job-listed',
        company: 'MiniMax',
        title: 'Infra',
        location: '上海',
        listedSalary: '30-50K·15薪',
        jd: '负责分布式系统建设，JD内旧范围 20-25K。',
      },
      {
        id: 'job-jd',
        company: '字节跳动',
        title: 'SRE',
        location: '北京',
        jd: '负责稳定性保障，月薪 28-42K·15薪。',
      },
      {
        id: 'job-none',
        company: 'Acme',
        title: 'Staff',
        location: '杭州',
        jd: '负责架构设计，具体面议。',
      },
    ],
    receipts: [
      { id: 'r1', opportunityId: 'job-listed', type: 'interview_confirmed', round: '一面', occurredAt: '2026-12-01T10:00:00Z', startsAt: '2026-12-04T10:00:00Z', endsAt: '2026-12-04T11:00:00Z', source: 'manual', confirmed: true, evidence: 'invite' },
    ],
    jobFeedback: {},
    jobMatches: {},
    jobNotes: {
      'job-listed': {
        slots: {
          comp: {
            text: '45k×16',
            source: 'manual',
            at: '2026-12-03T10:00:00Z',
            parsed: { currency: 'CNY', monthlyMin: 45000, monthlyMax: 45000, months: 16 },
          },
        },
        body: '',
        log: [],
        askedAt: {},
        pendingSuggestions: {},
      },
    },
  }

  const inspector = createHostInspector({
    store: { summary: async () => ({ resumes: [], defaultMasterTrackId: '' }) },
    getControl: () => control,
    exclusive: fn => fn(),
    commitControl: async fn => fn(control),
    publish: () => {},
  })

  const picker = await inspector.buildPickerData('', 'zh')
  const pickerListed = picker.jobs.find(j => j.id === 'job-listed')
  const pickerJd = picker.jobs.find(j => j.id === 'job-jd')
  const pickerNone = picker.jobs.find(j => j.id === 'job-none')
  assert.equal(pickerListed.listedSalary, '30-50K·15薪')
  assert.equal(pickerListed.salaryHint, '30-50K·15薪')
  assert.equal(pickerListed.salarySource, 'listed')
  assert.equal(pickerListed.comp.mine, '45k×16')
  assert.equal(pickerListed.comp.mineSource, 'manual')

  assert.equal(pickerJd.listedSalary, '')
  assert.equal(pickerJd.salaryHint, '28-42K·15薪')
  assert.equal(pickerJd.salarySource, 'jd')
  assert.equal(pickerJd.comp.mine, '')

  assert.equal(pickerNone.listedSalary, '')
  assert.equal(pickerNone.salaryHint, '')
  assert.equal(pickerNone.salarySource, '')

  const cmp = inspector.setJobsComparison({ jobIds: ['job-listed', 'job-jd', 'job-none'], locale: 'zh' })
  assert.equal(cmp.preInterviewSalaryHint, false)

  const snap = inspector.buildJobsSnapshot('zh', ['job-listed', 'job-jd', 'job-none'])
  const itemListed = snap.items.find(j => j.id === 'job-listed')
  const itemJd = snap.items.find(j => j.id === 'job-jd')
  const itemNone = snap.items.find(j => j.id === 'job-none')

  assert.equal(itemListed.listedSalary, '30-50K·15薪')
  assert.equal(itemListed.salaryHint, '30-50K·15薪')
  assert.equal(itemListed.salarySource, 'listed')
  assert.equal(itemListed.comp.mine, '45k×16')
  assert.equal(itemListed.comp.mineSource, 'manual')
  assert.equal(itemListed.comp.jd, '30-50K·15薪')
  assert.equal(itemListed.missingFlags.includes('未标薪资'), false)

  assert.equal(itemJd.listedSalary, '')
  assert.equal(itemJd.salaryHint, '28-42K·15薪')
  assert.equal(itemJd.salarySource, 'jd')
  assert.equal(itemJd.comp.mine, '')

  assert.equal(itemNone.listedSalary, '')
  assert.equal(itemNone.salaryHint, '')
  assert.equal(itemNone.salarySource, '')
  assert.equal(itemNone.missingFlags.includes('未标薪资'), true)
})

test('client JobCard, JobNotesSection, and SidebarWorkbench display listedSalary clearly labeled and separate from personal comp', async t => {
  const tempDir = await mkdtemp(join(tmpdir(), 'niuma-salary-ui-'))
  t.after(() => rm(tempDir, { recursive: true, force: true }))
  const outfile = join(tempDir, 'bundle.mjs')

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
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    }
    export function useReducer(reducer, init, initArg) {
      const slots = getSlots();
      const i = cursor++;
      if (!(i in slots)) slots[i] = initArg !== undefined ? init(initArg) : init;
      return [slots[i], action => { slots[i] = reducer(slots[i], action); }];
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
    export function useId() { const slots = getSlots(); const i = cursor++; slots[i] = slots[i] || ('id-' + i); return slots[i]; }
    export function useContext(ctx) { return ctx?._currentValue ?? ctx?.defaultValue ?? undefined; }
    export function useSyncExternalStore(_sub, getSnap) { return getSnap(); }
    export function createContext(defaultValue) {
      const ctx = { defaultValue, _currentValue: defaultValue, Provider: ({ value, children }) => { ctx._currentValue = value; return children; } };
      return ctx;
    }
    export const memo = c => c;
    export const forwardRef = fn => props => fn(props, null);
    export const Fragment = Symbol.for('react.fragment');
    export function isValidElement(x) { return Boolean(x && typeof x === 'object' && 'type' in x); }
    export function createElement(type, props, ...children) {
      const flat = children.length === 0 ? props?.children : children.length === 1 ? children[0] : children;
      return { type, props: { ...(props || {}), ...(flat !== undefined ? { children: flat } : {}) } };
    }
    export default { useState, useReducer, useRef, useMemo, useCallback, useEffect, useLayoutEffect, useId, useContext, useSyncExternalStore, createContext, memo, forwardRef, Fragment, isValidElement, createElement };
  `
  const primitivesShim = `
    const tagComp = name => ({ children, ...rest }) => ({ type: name, props: { ...rest, children } });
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
  const entrySrc = `
    import { JobCard } from ${JSON.stringify(join(ROOT, 'client', 'JobCard.jsx'))};
    import JobNotesSection from ${JSON.stringify(join(ROOT, 'client', 'JobNotesSection.jsx'))};
    import { InspectorBridgeStrip, SidebarWorkbench } from ${JSON.stringify(join(ROOT, 'client', 'SidebarWorkbench.jsx'))};
    import { I18nProvider, setActiveLocalePreference } from ${JSON.stringify(join(ROOT, 'client', 'i18n.jsx'))};
    import * as ReactShim from 'react';
    export { JobCard, JobNotesSection, InspectorBridgeStrip, SidebarWorkbench, I18nProvider, setActiveLocalePreference, ReactShim };
  `

  await esbuild({
    stdin: { contents: entrySrc, resolveDir: ROOT, loader: 'jsx' },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile,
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

  const savedWindow = globalThis.window
  const savedDoc = globalThis.document
  const savedFetch = globalThis.fetch
  const savedStorage = globalThis.localStorage
  globalThis.window = {
    location: { origin: 'http://127.0.0.1:0', pathname: '/', hash: '' },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: fn => fn(),
    navigator: { language: 'zh-CN' },
  }
  globalThis.document = {
    hidden: false,
    documentElement: { style: {} },
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    getElementsByTagName: () => [],
  }
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }

  const snapshotFixture = {
    version: 2,
    jobs: {
      activeFilter: 'compare',
      criteria: '薪资与方向',
      verdict: '均值得进一步沟通',
      watchouts: [],
      items: [
        {
          id: 'sb-listed-only',
          company: 'MiniMax',
          title: 'Agent',
          location: '上海',
          listedSalary: '30-50K·15薪',
          salaryHint: '30-50K·15薪',
          salarySource: 'listed',
          comp: { jd: '30-50K·15薪', jdCash: '45–75 万/年现金', mine: '', mineSource: '', mineCash: '', status: 'jd' },
          noteSlots: [],
        },
        {
          id: 'sb-both',
          company: '字节跳动',
          title: 'Infra',
          location: '北京',
          listedSalary: '35-55K·15薪',
          salaryHint: '35-55K·15薪',
          salarySource: 'listed',
          comp: { jd: '35-55K·15薪', jdCash: '52.5–82.5 万/年现金', mine: '48k×16', mineSource: 'manual', mineCash: '76.8 万/年现金', status: 'known' },
          noteSlots: [],
        },
        {
          id: 'sb-jd-only',
          company: '腾讯',
          title: 'SRE',
          location: '深圳',
          listedSalary: '',
          salaryHint: '25-40K',
          salarySource: 'jd',
          comp: { jd: '25-40K', jdCash: '', mine: '', mineSource: '', mineCash: '', status: 'jd' },
          noteSlots: [],
        },
      ],
    },
    resume: null,
  }
  globalThis.fetch = async url => {
    if (String(url).includes('inspector?view=snapshot')) {
      return Response.json(snapshotFixture)
    }
    return Response.json({ version: 2 })
  }

  try {
    const { JobCard, JobNotesSection, InspectorBridgeStrip, SidebarWorkbench, I18nProvider, setActiveLocalePreference, ReactShim } = await import(outfile)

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

    // 1. JobCard with listedSalary ONLY: renders labeled neutral chip, NEVER personal .ca-jc-comp-pill
    setActiveLocalePreference('zh', { persist: false })
    ReactShim.__reset()
    const cardListedOnly = renderTree({
      type: I18nProvider,
      props: {
        configLocale: 'zh',
        children: {
          type: JobCard,
          props: {
            item: { id: 'j1', company: 'MiniMax', title: 'Infra', location: '上海', listedSalary: '30-50K·15薪' },
            act: async () => ({}),
            onSelect: () => {},
          },
        },
      },
    })
    assert.equal(findAll(cardListedOnly, n => n.props?.className === 'ca-jc-comp-pill').length, 0)
    const listedOnlyJson = JSON.stringify(cardListedOnly)
    assert.equal(listedOnlyJson.includes('平台标示：30-50K·15薪'), true)

    // 2. JobCard with BOTH listedSalary & personal comp: renders personal pill primary + separate listed chip
    setActiveLocalePreference('en', { persist: false })
    ReactShim.__reset()
    const cardBoth = renderTree({
      type: I18nProvider,
      props: {
        configLocale: 'en',
        children: {
          type: JobCard,
          props: {
            item: {
              id: 'j2',
              company: 'MiniMax',
              title: 'Infra',
              location: 'Shanghai',
              listedSalary: '30-50K·15薪',
              jobNote: { slots: { comp: { text: '45k×16', source: 'manual' } }, body: '' },
            },
            act: async () => ({}),
            onSelect: () => {},
          },
        },
      },
    })
    const pills = findAll(cardBoth, n => n.props?.className === 'ca-jc-comp-pill')
    assert.equal(pills.length, 1)
    const cardBothJson = JSON.stringify(cardBoth)
    assert.equal(cardBothJson.includes('45k×16'), true)
    assert.equal(cardBothJson.includes('(manual)'), true)
    assert.equal(cardBothJson.includes('Listed: 30-50K·15薪'), true)

    // 3. JobNotesSection with listedSalary only vs both listedSalary + personal comp
    setActiveLocalePreference('zh', { persist: false })
    ReactShim.__reset()
    const notesListedOnly = renderTree({
      type: I18nProvider,
      props: {
        configLocale: 'zh',
        children: {
          type: JobNotesSection,
          props: { job: { id: 'j1', listedSalary: '30-50K·15薪', jobNote: null } },
        },
      },
    })
    const notesListedJson = JSON.stringify(notesListedOnly)
    assert.equal(notesListedJson.includes('平台标示：30-50K·15薪'), true)
    assert.equal(findAll(notesListedOnly, n => n.props?.className === 'ca-jd-notes-count').length, 0, 'Platform salary must not count as user note')

    ReactShim.__reset()
    const notesBoth = renderTree({
      type: I18nProvider,
      props: {
        configLocale: 'zh',
        children: {
          type: JobNotesSection,
          props: {
            job: {
              id: 'j2',
              listedSalary: '30-50K·15薪',
              jobNote: {
                slots: { comp: { text: '42k×15', source: 'chat', at: '2026-12-03T10:00:00Z' } },
                body: '',
                log: [],
                pendingSuggestions: {},
              },
            },
          },
        },
      },
    })
    const notesBothJson = JSON.stringify(notesBoth)
    assert.equal(notesBothJson.includes('42k×15'), true)
    assert.equal(notesBothJson.includes('平台标示：30-50K·15薪'), true)
    assert.equal(notesBothJson.includes('对话'), true)

    // 4. SidebarWorkbench InspectorBridgeStrip compare grid keeps personal comp primary and labels listed vs jd separately
    ReactShim.__reset()
    const renderStrip = () => renderTree({
      type: I18nProvider,
      props: {
        configLocale: 'zh',
        children: {
          type: InspectorBridgeStrip,
          props: {
            activeTab: 'jobs',
            compareState: {
              jobsState: snapshotFixture.jobs,
              compareItems: snapshotFixture.jobs.items,
              watchouts: [],
              hasBanner: true,
            },
            error: '',
            onFocusJob: () => {},
            onSendPrompt: () => {},
            postAction: async () => ({}),
            onClearCompare: () => {},
          },
        },
      },
    })
    const stripTree = renderStrip()
    const stripJson = JSON.stringify(stripTree)
    assert.equal(stripJson.includes('平台标示：30-50K·15薪'), true)
    assert.equal(stripJson.includes('48k×16'), true)
    assert.equal(stripJson.includes('（手填）'), true)
    assert.equal(stripJson.includes('平台标示：35-55K·15薪'), true)
    assert.equal(stripJson.includes('JD：25-40K'), true)

    // Clicking a listed-only salary button opens edit with empty draft (never copying listedSalary into personal comp)
    const listedBtn = findAll(stripTree, n => n.type === 'button' && n.props?.['data-public-salary-source'] === 'listed')[0]
    assert.ok(listedBtn)
    listedBtn.props.onClick()
    const stripEditing = renderStrip()
    const salaryInput = findAll(stripEditing, n => n.type === 'input' && String(n.props?.className || '').includes('ca-sb-cmp-salary-input'))[0]
    assert.equal(salaryInput?.props?.value, '', 'Editing personal comp must start empty rather than pre-filling listedSalary')

    assert.ok(SidebarWorkbench)
  } finally {
    globalThis.window = savedWindow
    globalThis.document = savedDoc
    globalThis.fetch = savedFetch
    globalThis.localStorage = savedStorage
  }
})

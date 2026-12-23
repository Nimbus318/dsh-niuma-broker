import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build as esbuild } from 'esbuild'

import { createFetchHarness } from './_fetch-harness.mjs'
import { buildCuaCollectPrompt } from '../src/cua-prompt.mjs'
import { registerBrokerDshTools } from '../src/dsh-tools.mjs'
import { apply } from '../src/host.mjs'
import { applyChatJobFacts, buildCompView, computeAskableForJobs, normalizeJobNotesMap, updateManualJobNote } from '../src/job-notes.mjs'
import { registerWorkbenchDshTools } from '../src/dsh-workbench-tools.mjs'
import { readProfileDiskState } from '../src/profile-store.mjs'
import {
  collectOpportunities,
  extractSalaryHint,
  fetchOpportunityDetail,
  mergeListedSalary,
  normalizeOpportunity,
  sanitizeListedSalary,
  upsertOpportunity,
} from '../src/opportunities.mjs'
import { createHostInspector } from '../src/host-inspector.mjs'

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
    import { PendingImportsDrawer } from ${JSON.stringify(join(ROOT, 'client', 'PendingImportsDrawer.jsx'))};
    import BoardSubscribeSheet from ${JSON.stringify(join(ROOT, 'client', 'BoardSubscribeSheet.jsx'))};
    import { InspectorBridgeStrip, SidebarWorkbench } from ${JSON.stringify(join(ROOT, 'client', 'SidebarWorkbench.jsx'))};
    import { I18nProvider, setActiveLocalePreference } from ${JSON.stringify(join(ROOT, 'client', 'i18n.jsx'))};
    import * as ReactShim from 'react';
    export { JobCard, JobNotesSection, PendingImportsDrawer, BoardSubscribeSheet, InspectorBridgeStrip, SidebarWorkbench, I18nProvider, setActiveLocalePreference, ReactShim };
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
        {
          id: 'sb-unknown-rumor',
          company: '小红书',
          title: 'MaaS 调度',
          location: '上海',
          listedSalary: '30-50K·15薪',
          salaryHint: '30-50K·15薪',
          salarySource: 'listed',
          comp: { jd: '30-50K·15薪', jdCash: '45–75 万/年现金', mine: '', unknownNote: '尚未谈薪；听说：同级约42k', mineSource: 'chat', mineCash: '', status: 'unknown', rumor: true },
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
    const { JobCard, JobNotesSection, PendingImportsDrawer, BoardSubscribeSheet, InspectorBridgeStrip, SidebarWorkbench, I18nProvider, setActiveLocalePreference, ReactShim } = await import(outfile)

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
    // Unknown status with rumor note displays rumor muted on row 1 and listedSalary ONCE (not duplicated!) on row 2
    assert.equal(stripJson.includes('尚未谈薪；听说：同级约42k'), true)
    const xhsItem = findAll(stripTree, n => n.props?.className === 'ca-sb-cmp-item').find(n => JSON.stringify(n).includes('小红书'))
    const xhsJson = JSON.stringify(xhsItem)
    assert.equal((xhsJson.match(/平台标示：30-50K·15薪/g) || []).length, 1, 'unknown status + listedSalary must render listedSalary exactly once')

    // Clicking a listed-only salary button opens edit with empty draft (never copying listedSalary into personal comp)
    const listedBtn = findAll(stripTree, n => n.type === 'button' && n.props?.['data-public-salary-source'] === 'listed')[0]
    assert.ok(listedBtn)
    listedBtn.props.onClick()
    const stripEditing = renderStrip()
    const salaryInput = findAll(stripEditing, n => n.type === 'input' && String(n.props?.className || '').includes('ca-sb-cmp-salary-input'))[0]
    assert.equal(salaryInput?.props?.value, '', 'Editing personal comp must start empty rather than pre-filling listedSalary')

    // 5. PendingImportsDrawer displays listedSalary on staged row and exposes listedSalary in edit form
    ReactShim.__reset()
    const renderPending = () => renderTree({
      type: I18nProvider,
      props: {
        configLocale: 'zh',
        children: {
          type: PendingImportsDrawer,
          props: {
            items: [{ id: 'p1', company: 'MiniMax', title: 'Infra', location: '上海', listedSalary: '35-55K·15薪', sourceSite: 'BOSS直聘', jd: '负责推理引擎' }],
            act: async () => ({}),
            busy: false,
            onClose: () => {},
          },
        },
      },
    })
    const pendingTree = renderPending()
    assert.equal(JSON.stringify(pendingTree).includes('平台标示：35-55K·15薪'), true)
    const editBtn = findAll(pendingTree, n => n.props?.className === 'ca-pending-act-edit')[0]
    editBtn.props.onClick()
    const pendingEditing = renderPending()
    const salInputs = findAll(pendingEditing, n => n.type === 'input' && n.props?.value === '35-55K·15薪')
    assert.equal(salInputs.length, 1, 'PendingImportsDrawer edit form must expose prefilled listedSalary input')

    // 6. BoardSubscribeSheet company-preview import forwards row.listedSalary in job-add payload
    ReactShim.__reset()
    const boardActions = []
    const previewState = {
      config: { boards: [], searchTerms: ['infra'], goal: 'AI Infra' },
      watch: { results: [] },
      opportunities: [],
      discoveredCompanies: {
        query: 'AI Infra',
        items: [{ company: 'OpenAI', domain: 'openai.com', provider: 'ashby', slug: 'openai', careersUrl: 'https://jobs.ashbyhq.com/openai' }],
      },
      marketProfile: { region: 'global' },
    }
    const boardAct = async (actionName, payload) => {
      boardActions.push({ actionName, payload })
      if (actionName === 'company-search-jobs') {
        return {
          ok: true,
          result: {
            previewOnly: true,
            totalFound: 1,
            candidates: [{
              company: 'OpenAI',
              title: 'Research Engineer',
              location: 'San Francisco',
              url: 'https://jobs.ashbyhq.com/openai/12345678-1234-1234-1234-123456789abc',
              jd: 'Complete job description without salary prose.',
              jdPreview: false,
              listedSalary: '$250K–$445K',
              publishedAt: '2026-12-03',
              provider: 'ashby',
              sourceId: 'ashby:openai',
              externalId: '12345678-1234-1234-1234-123456789abc',
            }],
          },
        }
      }
      if (actionName === 'job-add') return { ok: true, result: { committedCount: 1 } }
      return { ok: true }
    }
    const renderBoardSheet = () => renderTree({
      type: I18nProvider,
      props: {
        configLocale: 'en',
        children: {
          type: BoardSubscribeSheet,
          props: {
            open: true,
            initialTab: 'discover',
            state: previewState,
            busy: false,
            act: boardAct,
            onClose: () => {},
          },
        },
      },
    })
    const sheetTree1 = renderBoardSheet()
    const fetchJobsBtn = findAll(sheetTree1, n => n.type === 'button' && String(n.props?.className || '').includes('ca-jd-research-link') && typeof n.props?.onClick === 'function')[0]
    assert.ok(fetchJobsBtn, 'BoardSubscribeSheet discover card must expose preview fetch button')
    fetchJobsBtn.props.onClick()
    await new Promise(r => setTimeout(r, 0))
    const sheetTree2 = renderBoardSheet()
    const importBtn = findAll(sheetTree2, n => n.type === 'Button' && typeof n.props?.onClick === 'function' && /Import selected|导入所选/i.test(JSON.stringify(n.props?.children || '')))[0]
    assert.ok(importBtn, 'Company preview panel must expose import button')
    importBtn.props.onClick()
    await new Promise(r => setTimeout(r, 0))
    const jobAddCall = boardActions.find(a => a.actionName === 'job-add')
    assert.equal(jobAddCall?.payload?.captureMode, 'company-preview')
    assert.equal(jobAddCall?.payload?.jobs?.[0]?.listedSalary, '$250K–$445K')
    assert.equal(jobAddCall?.payload?.jobs?.[0]?.publishedAt, '2026-12-03')

    assert.ok(SidebarWorkbench)
  } finally {
    globalThis.window = savedWindow
    globalThis.document = savedDoc
    globalThis.fetch = savedFetch
    globalThis.localStorage = savedStorage
  }
})

test('ATS board collection, detail hydration, unknown-note grounding, and extractSalaryHint handle real-world edge cases accurately', async t => {
  // False positive guards (ZERO blacklist: bare numbers, QPS, Chinese counts, budgets, contracts, Series C)
  assert.equal(extractSalaryHint('工作地点 Base：上海 / 北京，负责分布式系统'), '')
  assert.equal(extractSalaryHint('Built based on PyTorch and CUDA kernels.'), '')
  assert.equal(extractSalaryHint('Base: 5+ years of experience in distributed systems'), '')
  assert.equal(extractSalaryHint('Base: 3 days/week in the office, remote otherwise.'), '')
  assert.equal(extractSalaryHint('工作地点 Base：3 天到岗（北京）'), '')
  assert.equal(extractSalaryHint('负责 10-20k QPS 的在线推理'), '')
  assert.equal(extractSalaryHint('峰值 QPS：10–20K'), '')
  assert.equal(extractSalaryHint('支撑 10-20万用户，管理 50-100万台服务器'), '')
  assert.equal(extractSalaryHint('支持 32-128K 上下文窗口'), '')
  assert.equal(extractSalaryHint('薪资面议，负责管理 10–20 万元广告预算'), '')
  assert.equal(extractSalaryHint('Manage annual contracts from $150,000–$250,000.'), '')
  assert.equal(extractSalaryHint('具备薪酬体系设计经验，3年以上'), '')
  assert.equal(extractSalaryHint('We raised from $10,000,000 to $20,000,000 in the Series C.'), '')
  assert.equal(extractSalaryHint('We raised $100,000 to $200,000 in seed grants.'), '')
  // Whitelist-only precision: sentence-order independent, fixed single salary, cadence preservation, annual non-multiplication
  assert.equal(extractSalaryHint('Support 8–20 workers. Base: $250K – $445K'), '$250K – $445K')
  assert.equal(extractSalaryHint('Base salary: $90,000 to $110,000. Manage annual contracts from $150,000–$250,000.'), '$90,000 to $110,000')
  assert.equal(extractSalaryHint('Manage annual contracts from $150,000–$250,000. Base salary: $90,000 to $110,000.'), '$90,000 to $110,000')
  assert.equal(extractSalaryHint('Base salary is $300,000.'), '$300,000')
  assert.equal(extractSalaryHint('The base salary for this role is $180,000 to $220,000 USD.'), '$180,000 to $220,000 USD')
  assert.equal(extractSalaryHint('Annual Salary: $190,000 — $230,000 USD plus equity.'), '$190,000 — $230,000 USD')
  assert.equal(extractSalaryHint('Annual salary is $180,000 to $220,000 USD.'), '$180,000 to $220,000 USD')
  assert.equal(extractSalaryHint('OTE: $180,000–$210,000 USD'), 'OTE $180,000–$210,000 USD')
  assert.equal(extractSalaryHint('Hourly rate: $85–$110'), '$85–$110/hr')
  assert.equal(extractSalaryHint('Monthly salary: $10,000–$12,000'), '$10,000–$12,000/mo')
  assert.equal(extractSalaryHint('Base: $250K – $445K'), '$250K – $445K')
  assert.equal(extractSalaryHint('月薪：20k-30k·14薪'), '20k-30k·14薪')
  assert.equal(extractSalaryHint('月薪：15000–25000元'), '月薪：15000–25000元')
  assert.equal(extractSalaryHint('月薪：15000元至25000元'), '月薪：15000元至25000元')
  assert.equal(extractSalaryHint('月薪：3万元-5万元'), '月薪：3万元-5万元')
  assert.equal(extractSalaryHint('月薪15K至25K'), '月薪15K至25K')
  assert.equal(extractSalaryHint('年薪：30–50万·14薪'), '年薪：30–50万·14薪')
  assert.equal(buildCompView(null, extractSalaryHint('年薪：30–50万·14薪'), 'zh').jdCash, '', 'Annual salary label must never be multiplied by 14 months')
  assert.equal(buildCompView(null, '30-50万·14薪', 'zh').jdCash, '', 'Annual wan figure must never be multiplied by 14 months')
  const bonusPctNote = updateManualJobNote({}, 'j-bonus', { slot: 'comp', text: '$180,000 15% bonus' }).note
  assert.equal(buildCompView(bonusPctNote, '', 'en').mineCash, '', 'Bonus percentage after space must never be parsed as 15 months')
  const bonusDecNote = updateManualJobNote({}, 'j-bonus-dec', { slot: 'comp', text: '$180,000 × 15.5% bonus' }).note
  assert.equal(buildCompView(bonusDecNote, '', 'en').mineCash, '', 'Decimal bonus percentage after × must never be parsed as 15 months')
  const reloadedBadManual = normalizeJobNotesMap({
    'j-legacy': { slots: { comp: { text: '$180,000 15% bonus', source: 'manual', parsed: { currency: 'USD', monthlyMin: 180000, monthlyMax: 180000, months: 15 } } } },
  })
  assert.equal(buildCompView(reloadedBadManual['j-legacy'], '', 'en').mineCash, '', 'Reloaded manual note must re-derive parsed comp via parseManualCompText')
  assert.equal(buildCompView(updateManualJobNote({}, 'j-sp1', { slot: 'comp', text: '35k 15薪' }).note, '', 'zh').mineCash, '52.5 万/年现金')
  assert.equal(buildCompView(updateManualJobNote({}, 'j-sp2', { slot: 'comp', text: '35k 15个月' }).note, '', 'zh').mineCash, '52.5 万/年现金')

  // Budget prose must NOT suppress interview-stage salary follow-up, and workbench tools expose salarySource
  const budgetHint = extractSalaryHint('薪资面议，负责管理 10–20 万元广告预算')
  assert.equal(budgetHint, '')
  const askableBudget = computeAskableForJobs(
    [{ id: 'job-budget', stage: 'interview_confirmed', location: '上海', jd: '薪资面议，负责管理 10–20 万元广告预算', salaryHint: budgetHint }],
    {},
  )
  assert.equal(askableBudget.askableByJobId['job-budget']?.includes('comp'), true, 'Negotiable budget JD must still ask comp at interview stage')

  const wbTools = new Map()
  registerWorkbenchDshTools({
    optionalService: k => (k === 'tools' ? { register: def => { wbTools.set(def.name, def); return () => {} } } : undefined),
    inspector: {
      getUiContext: () => ({ tab: 'jobs' }),
      buildPickerData: async () => ({
        jobs: [
          { id: 'j-listed', company: 'OpenAI', title: 'RE', location: 'SF', stageLabel: '在看', pinned: false, closed: false, salarySource: 'listed', comp: { jd: '$250K–$445K' } },
          { id: 'j-jd', company: '美团', title: 'Agent', location: '上海', stageLabel: '在看', pinned: false, closed: false, salarySource: 'jd', comp: { jd: '32-48K·15薪' } },
        ],
      }),
      setJobsComparison: ({ jobIds }) => ({ version: 1, jobIds, askableByJobId: {} }),
      buildJobsSnapshot: () => ({
        items: [
          { id: 'j-listed', company: 'OpenAI', title: 'RE', location: 'SF', stageLabel: '在看', salaryHint: '$250K–$445K', salarySource: 'listed', comp: { jd: '$250K–$445K' }, noteSlots: [], askable: [], missingFlags: [], quotes: [] },
          { id: 'j-jd', company: '美团', title: 'Agent', location: '上海', stageLabel: '在看', salaryHint: '32-48K·15薪', salarySource: 'jd', comp: { jd: '32-48K·15薪' }, noteSlots: [], askable: [], missingFlags: [], quotes: [] },
        ],
      }),
    },
    getControl: () => ({ config: { sendToModel: true } }),
    getLocale: () => 'zh',
  })
  const listOut = JSON.parse(await wbTools.get('career_broker_list_focus_jobs').execute({}))
  assert.equal(listOut.jobs.find(j => j.id === 'j-listed')?.salarySource, 'listed')
  assert.equal(listOut.jobs.find(j => j.id === 'j-jd')?.salarySource, 'jd')
  const cmpOut = JSON.parse(await wbTools.get('career_broker_compare_jobs').execute({ jobIds: ['j-listed', 'j-jd'] }))
  assert.equal(cmpOut.summary.find(j => j.id === 'j-listed')?.salarySource, 'listed')
  assert.equal(cmpOut.summary.find(j => j.id === 'j-jd')?.salarySource, 'jd')

  // Ashby: prefer scrapeableCompensationSalarySummary, strip trailing "• Offers ..." from tier summaries, skip equity-only
  const ashby = await collectOpportunities([{ provider: 'ashby', slug: 'openai', company: 'OpenAI' }], {
    now: () => '2026-12-06T00:00:00Z',
    fetchImpl: async url => {
      assert.match(String(url), /includeCompensation=true/)
      return Response.json({
        jobs: [
          {
            isListed: true,
            jobUrl: 'https://jobs.ashbyhq.com/openai/12345678-1234-1234-1234-123456789abc',
            title: 'Research Engineer',
            location: 'San Francisco',
            descriptionPlain: 'Work on LLM inference.',
            compensation: {
              compensationTierSummary: '$207K – $285K • Offers Equity',
              scrapeableCompensationSalarySummary: '$207K - $285K',
            },
          },
          {
            isListed: true,
            jobUrl: 'https://jobs.ashbyhq.com/openai/22345678-1234-1234-1234-123456789abc',
            title: 'Account Executive',
            location: 'New York',
            descriptionPlain: 'Enterprise sales.',
            compensation: { compensationTierSummary: '$200K • Offers Equity • Offers Commission' },
          },
          {
            isListed: true,
            jobUrl: 'https://jobs.ashbyhq.com/openai/32345678-1234-1234-1234-123456789abc',
            title: 'Founder Fellow',
            location: 'San Francisco',
            descriptionPlain: 'Fellowship.',
            compensation: { compensationTierSummary: 'Offers Equity' },
          },
          {
            isListed: true,
            jobUrl: 'https://jobs.ashbyhq.com/openai/42345678-1234-1234-1234-123456789abc',
            title: 'Founding Engineer',
            location: 'San Francisco',
            descriptionPlain: 'Early equity role.',
            compensation: { compensationTierSummary: '0.5% – 1.75%' },
          },
          {
            isListed: true,
            jobUrl: 'https://jobs.ashbyhq.com/openai/52345678-1234-1234-1234-123456789abc',
            title: 'Bengaluru Engineer',
            location: 'Bengaluru',
            descriptionPlain: 'India engineering role.',
            compensation: { scrapeableCompensationSalarySummary: '₹2,000,000 – ₹3,000,000' },
          },
        ],
      })
    },
  })
  assert.equal(ashby.opportunities[0]?.listedSalary, '$207K - $285K')
  assert.equal(ashby.opportunities[1]?.listedSalary, '$200K')
  assert.equal(ashby.opportunities[2]?.listedSalary, undefined)
  assert.equal(ashby.opportunities[3]?.listedSalary, undefined)
  assert.equal(ashby.opportunities[4]?.listedSalary, '₹2,000,000 – ₹3,000,000')

  // Greenhouse bonus/commission/RSU-only pay_input_ranges must not shadow JD base salary
  const ghBonusOnly = await collectOpportunities([{ provider: 'greenhouse', slug: 'acme', company: 'Acme' }], {
    now: () => '2026-12-06T00:00:00Z',
    fetchImpl: async () => Response.json({
      jobs: [
        {
          id: 7777,
          title: 'Senior Engineer',
          location: { name: 'Remote' },
          content: '<div>Base salary: $150,000.</div>',
          pay_input_ranges: [{ min_cents: 1500000, max_cents: 2000000, currency_type: 'USD', title: 'Annual Bonus Pay' }],
        },
        {
          id: 7778,
          title: 'Sales Rep',
          location: { name: 'Remote' },
          content: '<div>Base salary: $150,000.</div>',
          pay_input_ranges: [{ min_cents: 1500000, max_cents: 2000000, currency_type: 'USD', title: 'Commissions' }],
        },
        {
          id: 7779,
          title: 'Staff Engineer',
          location: { name: 'Remote' },
          content: '<div>Base salary: $150,000.</div>',
          pay_input_ranges: [{ min_cents: 1500000, max_cents: 2000000, currency_type: 'USD', title: 'RSUs' }],
        },
      ],
    }),
  })
  for (const opp of ghBonusOnly.opportunities) {
    assert.equal(opp.listedSalary, undefined)
    assert.equal(extractSalaryHint(opp.jd, opp.listedSalary), '$150,000')
  }

  // Lever: exact interval mapping (semi-month-salary !== per-month-salary)
  const lever = await collectOpportunities([{ provider: 'lever', slug: 'acme', company: 'Acme' }], {
    now: () => '2026-12-06T00:00:00Z',
    fetchImpl: async () => Response.json([
      {
        id: 'abc-123',
        text: 'Staff Infra',
        categories: { location: 'Remote' },
        descriptionPlain: 'Build infra.',
        salaryRange: { currency: 'USD', interval: 'per-year-salary', min: 200000, max: 260000 },
      },
      {
        id: 'abc-124',
        text: 'Ops Monthly',
        categories: { location: 'Remote' },
        descriptionPlain: 'Monthly role.',
        salaryRange: { currency: 'USD', interval: 'per-month-salary', min: 3000, max: 4000 },
      },
      {
        id: 'abc-125',
        text: 'Ops Semi-Monthly',
        categories: { location: 'Remote' },
        descriptionPlain: 'Semi-monthly role.',
        salaryRange: { currency: 'USD', interval: 'semi-month-salary', min: 3000, max: 4000 },
      },
    ]),
  })
  assert.equal(lever.opportunities[0]?.listedSalary, '$200K–$260K')
  assert.equal(lever.opportunities[1]?.listedSalary, '$3K–$4K/mo')
  assert.equal(lever.opportunities[2]?.listedSalary, '$3K–$4K/semi-mo')

  // Greenhouse: pay_transparency=true on detail + multi-zone + monthly MXN (no 147K) + HTML monthly/multi-zone fallback
  let detailSeenUrl = ''
  const ghDetail = await fetchOpportunityDetail({
    id: 'greenhouse:smithrx:8967498002',
    provider: 'greenhouse',
    sourceId: 'greenhouse:smithrx',
    externalId: '8967498002',
    url: 'https://job-boards.greenhouse.io/smithrx/jobs/8967498002',
  }, {
    fetchImpl: async url => {
      detailSeenUrl = String(url)
      return Response.json({
        content: '<div>Remote Director</div>',
        pay_input_ranges: [
          { min_cents: 19890000, max_cents: 23400000, currency_type: 'USD', title: 'Zone A Pay Range' },
          { min_cents: 18230000, max_cents: 21450000, currency_type: 'USD', title: 'Zone B Pay Range' },
          { min_cents: 16580000, max_cents: 19500000, currency_type: 'USD', title: 'Zone C Pay Range' },
        ],
      })
    },
  })
  assert.match(detailSeenUrl, /pay_transparency=true/)
  assert.equal(ghDetail.listedSalary, '$165,800–$234,000 (varies by location)')

  const ghTwoRegion = await fetchOpportunityDetail({
    id: 'greenhouse:acme:101',
    provider: 'greenhouse',
    sourceId: 'greenhouse:acme',
    externalId: '101',
    url: 'https://job-boards.greenhouse.io/acme/jobs/101',
  }, {
    fetchImpl: async () => Response.json({
      content: '<div>Global role</div>',
      pay_input_ranges: [
        { min_cents: 27000000, max_cents: 34500000, currency_type: 'USD', title: 'US Annual Salary' },
        { min_cents: 22500000, max_cents: 25500000, currency_type: 'GBP', title: 'UK Annual Salary' },
      ],
    }),
  })
  assert.equal(ghTwoRegion.listedSalary, 'US: $270K–$345K · UK: £225K–£255K')

  const ghMonthlyMxn = await fetchOpportunityDetail({
    id: 'greenhouse:airbnb:202',
    provider: 'greenhouse',
    sourceId: 'greenhouse:airbnb',
    externalId: '202',
    url: 'https://job-boards.greenhouse.io/airbnb/jobs/202',
  }, {
    fetchImpl: async () => Response.json({
      content: '<div>Mexico role</div>',
      pay_input_ranges: [
        { min_cents: 14700000, max_cents: 18300000, currency_type: 'MXN', title: 'Mexico Monthly Pay Range' },
      ],
    }),
  })
  assert.equal(ghMonthlyMxn.listedSalary, 'MXN 147,000–183,000/mo')

  const ghMonthlyHtml = await fetchOpportunityDetail({
    id: 'greenhouse:airbnb:203',
    provider: 'greenhouse',
    sourceId: 'greenhouse:airbnb',
    externalId: '203',
    url: 'https://job-boards.greenhouse.io/airbnb/jobs/203',
  }, {
    fetchImpl: async () => Response.json({
      content: '&lt;div class=&quot;title&quot;&gt;Mexico Monthly Pay Range&lt;/div&gt;&lt;div class=&quot;pay-range&quot;&gt;&lt;span&gt;$147,000&lt;/span&gt;&lt;span class=&quot;divider&quot;&gt;&amp;mdash;&lt;/span&gt;&lt;span&gt;$183,000 MXN&lt;/span&gt;&lt;/div&gt;',
    }),
  })
  assert.equal(ghMonthlyHtml.listedSalary, '$147,000—$183,000 MXN/mo')

  const ghMultiHtml = await fetchOpportunityDetail({
    id: 'greenhouse:smithrx:204',
    provider: 'greenhouse',
    sourceId: 'greenhouse:smithrx',
    externalId: '204',
    url: 'https://job-boards.greenhouse.io/smithrx/jobs/204',
  }, {
    fetchImpl: async () => Response.json({
      content: '&lt;div class=&quot;pay-range&quot;&gt;$198,900—$234,000 USD&lt;/div&gt;&lt;div class=&quot;pay-range&quot;&gt;$165,800—$195,000 USD&lt;/div&gt;',
    }),
  })
  assert.equal(ghMultiHtml.listedSalary, 'Varies by location')

  // Annual paid monthly must stay annual (never /mo), HTML title without period falls back to adjacent description,
  // and Base + OTE for the same city never merge into a fake "(varies by location)" span
  const ghAnnualPaidMonthly = await fetchOpportunityDetail({
    id: 'greenhouse:acme:205',
    provider: 'greenhouse',
    sourceId: 'greenhouse:acme',
    externalId: '205',
    url: 'https://job-boards.greenhouse.io/acme/jobs/205',
  }, {
    fetchImpl: async () => Response.json({
      content: '<div>Role</div>',
      pay_input_ranges: [
        { min_cents: 12000000, max_cents: 15000000, currency_type: 'USD', title: 'Annual Base Salary (Paid Monthly)' },
      ],
    }),
  })
  assert.equal(ghAnnualPaidMonthly.listedSalary, '$120K–$150K')

  const ghHtmlTitleFallbackDesc = await fetchOpportunityDetail({
    id: 'greenhouse:airbnb:206',
    provider: 'greenhouse',
    sourceId: 'greenhouse:airbnb',
    externalId: '206',
    url: 'https://job-boards.greenhouse.io/airbnb/jobs/206',
  }, {
    fetchImpl: async () => Response.json({
      content: '&lt;div class=&quot;description&quot;&gt;This is the monthly base salary.&lt;/div&gt;&lt;div class=&quot;title&quot;&gt;Mexico Pay Range&lt;/div&gt;&lt;div class=&quot;pay-range&quot;&gt;$147,000—$183,000 MXN&lt;/div&gt;',
    }),
  })
  assert.equal(ghHtmlTitleFallbackDesc.listedSalary, '$147,000—$183,000 MXN/mo')

  const ghBaseAndOte = await fetchOpportunityDetail({
    id: 'greenhouse:acme:207',
    provider: 'greenhouse',
    sourceId: 'greenhouse:acme',
    externalId: '207',
    url: 'https://job-boards.greenhouse.io/acme/jobs/207',
  }, {
    fetchImpl: async () => Response.json({
      content: '<div>Sales role</div>',
      pay_input_ranges: [
        { min_cents: 10000000, max_cents: 12000000, currency_type: 'USD', title: 'New York Base Salary' },
        { min_cents: 18000000, max_cents: 21000000, currency_type: 'USD', title: 'New York On-Target Earnings' },
      ],
    }),
  })
  assert.equal(ghBaseAndOte.listedSalary, 'New York Base: $100K–$120K · New York OTE: $180K–$210K')

  // Oversized Greenhouse board fallback requests pay_transparency=true and keeps structured listedSalary
  const huge = 'x'.repeat(8 * 1024 * 1024 + 64)
  const ghOversized = await collectOpportunities([{ provider: 'greenhouse', slug: 'anthropic', company: 'Anthropic' }], {
    now: () => '2026-12-06T00:00:00Z',
    fetchImpl: async url => {
      if (String(url).includes('content=true')) return new Response(huge, { headers: { 'content-type': 'application/json' } })
      assert.match(String(url), /pay_transparency=true/)
      return Response.json({
        jobs: [{
          id: 5050,
          title: 'Research Engineer',
          location: { name: 'San Francisco' },
          pay_input_ranges: [{ min_cents: 19000000, max_cents: 23000000, currency_type: 'USD', title: 'Annual Salary:' }],
        }],
      })
    },
  })
  assert.equal(ghOversized.opportunities[0]?.listedSalary, '$190K–$230K')

  // Host fetch-job-jd hydrates missing listedSalary without calling LLM (verified with sendToModel=true + positive control),
  // does not overwrite concurrent user-saved listedSalary, and company-preview job-add persists listedSalary
  const hostDir = await mkdtemp(join(tmpdir(), 'niuma-salary-hydrate-'))
  t.after(() => rm(hostDir, { recursive: true, force: true }))
  let releaseDelayedFetch
  const delayedFetchReady = new Promise(resolve => { releaseDelayedFetch = resolve })
  let releaseDelayedResponse
  const delayedResponseGate = new Promise(resolve => { releaseDelayedResponse = resolve })
  const origGlobalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const href = String(url)
    if (href === 'https://boards-api.greenhouse.io/v1/boards/anthropic/jobs?content=true&pay_transparency=true') {
      return Response.json({
        jobs: [
          {
            id: 5050,
            title: 'Research Engineer',
            location: { name: 'San Francisco' },
            content: '<div>Already cached complete job description without salary prose: build distributed inference engines and cluster schedulers.</div>',
          },
          {
            id: 5051,
            title: 'AI Infra Engineer',
            location: { name: 'San Francisco' },
            content: '',
          },
          {
            id: 5052,
            title: 'Race Test Engineer',
            location: { name: 'San Francisco' },
            content: '<div>Already cached complete job description for race verification.</div>',
          },
        ],
      })
    }
    if (href === 'https://boards-api.greenhouse.io/v1/boards/anthropic/jobs/5050?pay_transparency=true') {
      return Response.json({
        content: '<div>Already cached complete job description without salary prose: build distributed inference engines and cluster schedulers.</div>',
        pay_input_ranges: [{ min_cents: 19000000, max_cents: 23000000, currency_type: 'USD', title: 'Annual Salary:' }],
      })
    }
    if (href === 'https://boards-api.greenhouse.io/v1/boards/anthropic/jobs/5051?pay_transparency=true') {
      return Response.json({
        content: '<div>Full hydrated JD for AI Infra Engineer: design and operate distributed GPU training and vLLM serving clusters at 1000+ GPU scale with Kubernetes schedulers and telemetry pipelines.</div>',
        pay_input_ranges: [{ min_cents: 21000000, max_cents: 26000000, currency_type: 'USD', title: 'Annual Salary:' }],
      })
    }
    if (href === 'https://boards-api.greenhouse.io/v1/boards/anthropic/jobs/5052?pay_transparency=true') {
      releaseDelayedFetch()
      await delayedResponseGate
      return Response.json({
        content: '<div>Already cached complete job description for race verification.</div>',
        pay_input_ranges: [{ min_cents: 10000000, max_cents: 15000000, currency_type: 'USD', title: 'Annual Salary:' }],
      })
    }
    return origGlobalFetch(url, init)
  }
  t.after(() => { globalThis.fetch = origGlobalFetch })
  const harness = createFetchHarness()
  let dispose
  let llmPrepareCalls = 0
  await apply({
    profileContext: { dir: hostDir },
    connection: harness.connection,
    sessionQuery: { listSessions: async () => [], readSession: async () => ({ session: { id: 'x' }, events: [] }) },
    llm: {
      listProviders: () => [{ id: 'mock', name: 'Mock', models: [{ id: 'fast', name: 'Fast' }] }],
      resolveModelInfo: async () => ({ context: { contextWindow: 64_000 }, defaultMaxTokens: 4096 }),
      prepareCall: async () => {
        llmPrepareCalls += 1
        return {
          model: { provider: 'mock', id: 'fast' },
          async *stream() {
            yield { type: 'text-delta', text: JSON.stringify({ items: [] }) }
          },
        }
      },
    },
    get: () => undefined,
    on() {},
    emit() {},
    provide() {},
    effect(fn) { dispose = fn() },
  })
  t.after(async () => { await dispose?.() })
  await harness.call('GET', '/api/career-agent/state')
  const initCfgRes = await harness.call('POST', '/api/career-agent/action', {
    action: 'configure',
    config: {
      mode: 'search',
      sendToModel: false,
      model: 'mock:fast',
      goal: 'AI Infra Engineer',
      boards: [{ provider: 'greenhouse', slug: 'anthropic', company: 'Anthropic', label: 'Anthropic' }],
    },
  })
  assert.equal(initCfgRes.status, 200)
  const impRes = await harness.call('POST', '/api/career-agent/action', {
    action: 'resume-import',
    title: 'Master',
    text: '# Candidate\n\n## Experience\n- Built distributed GPU training and vLLM serving clusters at 1000+ GPU scale on Kubernetes.\n- Designed CUDA inference scheduling and telemetry pipelines.',
  })
  assert.equal(impRes.status, 200)
  const revRes = await harness.call('POST', '/api/career-agent/action', {
    action: 'resume-review',
    id: impRes.data.result.id,
    decision: 'approve',
  })
  assert.equal(revRes.status, 200)
  const scanRes = await harness.call('POST', '/api/career-agent/action', { action: 'run', scope: 'boards' })
  assert.equal(scanRes.status, 200)
  const cfgRes = await harness.call('POST', '/api/career-agent/action', {
    action: 'configure',
    config: { sendToModel: true },
  })
  assert.equal(cfgRes.status, 200, 'configure action must succeed so sendToModel=true is truly active')
  const cfgState = (await harness.call('GET', '/api/career-agent/state')).data
  assert.equal(cfgState.config.sendToModel, true)
  const previewAddRes = await harness.call('POST', '/api/career-agent/action', {
    action: 'job-add',
    captureMode: 'company-preview',
    jobs: [{
      company: 'OpenAI',
      title: 'Research Engineer',
      location: 'San Francisco',
      url: 'https://jobs.ashbyhq.com/openai/12345678-1234-1234-1234-123456789abc',
      jd: 'Complete JD without salary prose.',
      jdPreview: false,
      listedSalary: '$250K–$445K',
      detailProvider: 'ashby',
      detailSourceId: 'ashby:openai',
      externalId: '12345678-1234-1234-1234-123456789abc',
    }],
  })
  assert.equal(previewAddRes.status, 200)
  const stateBeforeHydrate = (await harness.call('GET', '/api/career-agent/state')).data
  const cachedGhJob = stateBeforeHydrate.opportunities.find(o => o.id === 'greenhouse:anthropic:5050')
  const previewGhJob = stateBeforeHydrate.opportunities.find(o => o.id === 'greenhouse:anthropic:5051')
  const raceGhJob = stateBeforeHydrate.opportunities.find(o => o.id === 'greenhouse:anthropic:5052')
  assert.ok(cachedGhJob && !cachedGhJob.listedSalary)
  const hydRes = await harness.call('POST', '/api/career-agent/action', { action: 'fetch-job-jd', id: cachedGhJob.id })
  assert.equal(hydRes.status, 200)
  await new Promise(r => setTimeout(r, 40))
  assert.equal(llmPrepareCalls, 0, 'Salary-only hydration on complete JD must not trigger AI triage even with sendToModel=true')

  // Positive control: completing an incomplete board JD DOES trigger AI triage
  const previewHydRes = await harness.call('POST', '/api/career-agent/action', { action: 'fetch-job-jd', id: previewGhJob.id })
  assert.equal(previewHydRes.status, 200)
  for (let i = 0; i < 20 && llmPrepareCalls === 0; i += 1) await new Promise(r => setTimeout(r, 20))
  assert.equal(llmPrepareCalls >= 1, true, 'Positive control: JD completion with sendToModel=true must trigger AI triage')

  // Concurrent race: delayed ATS salary backfill must NOT overwrite listedSalary saved via job-add in the meantime
  const delayedHydPromise = harness.call('POST', '/api/career-agent/action', { action: 'fetch-job-jd', id: raceGhJob.id })
  await delayedFetchReady
  const concurrentSaveRes = await harness.call('POST', '/api/career-agent/action', {
    action: 'job-add',
    jobs: [{
      company: 'Anthropic',
      title: 'Race Test Engineer',
      location: 'San Francisco',
      url: 'https://job-boards.greenhouse.io/anthropic/jobs/5052',
      jd: 'Already cached complete job description for race verification.',
      listedSalary: '$180K–$230K',
    }],
  })
  assert.equal(concurrentSaveRes.status, 200)
  releaseDelayedResponse()
  const delayedHydRes = await delayedHydPromise
  assert.equal(delayedHydRes.status, 200)

  const diskAfter = await readProfileDiskState(join(hostDir, 'career-broker'))
  const previewSaved = diskAfter.opportunities.find(o => o.url === 'https://jobs.ashbyhq.com/openai/12345678-1234-1234-1234-123456789abc')
  assert.equal(previewSaved?.listedSalary, '$250K–$445K')
  const hydratedJob = diskAfter.opportunities.find(o => o.id === cachedGhJob.id)
  assert.equal(hydratedJob?.listedSalary, '$190K–$230K')
  const raceSavedJob = diskAfter.opportunities.find(o => o.id === raceGhJob.id)
  assert.equal(raceSavedJob?.listedSalary, '$180K–$230K', 'In-flight ATS backfill must not overwrite user-saved listedSalary')

  // Unknown-status comp notes enforce numeric grounding (including comma-grouped numbers like $150,000 vs $150)
  const writeUnknownBad = applyChatJobFacts(
    {},
    'job-1',
    [{ slot: 'comp', status: 'unknown', text: 'Offer: $150K', said: "We haven't discussed pay." }],
    { userTexts: ["We haven't discussed pay."] },
  )
  assert.equal(writeUnknownBad.applied.length, 0)
  assert.equal(writeUnknownBad.rejected[0]?.reason, 'ungrounded_number')

  const writeCommaInflated = applyChatJobFacts(
    {},
    'job-1',
    [{ slot: 'comp', status: 'unknown', text: 'Offer: $150,000', said: 'They only mentioned a $150 travel allowance.' }],
    { userTexts: ['They only mentioned a $150 travel allowance.'] },
  )
  assert.equal(writeCommaInflated.applied.length, 0)
  assert.equal(writeCommaInflated.rejected[0]?.reason, 'ungrounded_number')

  const legacyCommaBad = buildCompView({
    slots: { comp: { status: 'unknown', text: 'Offer: $150,000', source: 'chat', said: 'They only mentioned a $150 travel allowance.' } },
  }, '$200K–$250K', 'en')
  assert.equal(legacyCommaBad.unknownNote, '', '1000x comma-inflated persisted unknown note must not render')

  const legacyBadComp = buildCompView({
    slots: { comp: { status: 'unknown', text: 'Offer: $150K', source: 'chat', said: "We haven't discussed pay." } },
  }, '$200K–$250K', 'en')
  assert.equal(legacyBadComp.unknownNote, '', 'Ungrounded persisted unknown note must fall back to localized unknown status')
  assert.equal(legacyBadComp.status, 'unknown')

  const groundedRumor = buildCompView({
    slots: { comp: { status: 'unknown', text: '尚未谈薪；听说：同级约42k', source: 'chat', said: '小红书还没谈薪，听说同级约42k' } },
  }, '30-50K·15薪', 'zh')
  assert.equal(groundedRumor.unknownNote, '尚未谈薪；听说：同级约42k')
  assert.equal(groundedRumor.rumor, true)
})

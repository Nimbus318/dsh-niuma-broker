import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFetchHarness } from './_fetch-harness.mjs'
import { registerWorkbenchDshTools } from '../src/dsh-workbench-tools.mjs'
import { organizeResumeVersions } from '../src/resume-versions.mjs'
import { apply } from '../src/host.mjs'

async function mountHostFixture(t, { sendToModel = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'niuma-v020-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const harness = createFetchHarness()
  const registeredTools = new Map()
  const effects = []
  const events = []

  const ctx = {
    profileContext: { dir },
    connection: harness.connection,
    sessionQuery: {
      listSessions: async () => [],
      readTitleSnapshots: async () => [],
      readSession: async () => ({ events: [] }),
    },
    llm: {
      listProviders: () => [],
      listModels: async () => [],
    },
    tools: {
      register(def) {
        registeredTools.set(def.name, def)
        return () => registeredTools.delete(def.name)
      },
    },
    emit(type, payload) {
      events.push({ type, payload })
    },
    on() {
      return () => {}
    },
    provide() {},
    get(key) {
      return key === 'tools' ? ctx.tools : null
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return dispose
    },
  }

  // Pre-seed control state cleanly via action endpoints after apply
  await apply(ctx)
  t.after(async () => {
    for (const fn of effects.splice(0)) await fn()
  })

  const callGet = async (path, headers = {}) => {
    const res = await harness.dispatch(`/api/career-agent/${path}`, { method: 'GET', headers })
    return { status: res.status, data: await res.json() }
  }
  const callPost = async (path, body) => {
    const res = await harness.dispatch(`/api/career-agent/${path}`, {
      method: 'POST',
      headers: { 'x-career-agent': '1' },
      body: JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() }
  }

  if (sendToModel) {
    const cfgRes = await callPost('action', { action: 'configure', config: { sendToModel: true } })
    assert.equal(cfgRes.status, 200)
  }

  return { dir, harness, registeredTools, events, callGet, callPost }
}

test('v0.2.0 workbench tools enforce sendToModel=false strictly while local inspector HTTP routes still work', async t => {
  const { registeredTools, callGet, callPost } = await mountHostFixture(t, { sendToModel: false })

  // Seed jobs and resume locally
  await callPost('action', {
    action: 'job-add',
    job: {
      company: 'AcmeCloud',
      title: 'GPU Platform Engineer',
      location: 'Shanghai',
      url: 'https://acme.example.com/jobs/1',
      jd: '负责 Kubernetes GPU 调度与推理服务性能优化，要求 3 年 Go 经验。薪资 45-65K。',
    },
  })
  await callPost('action', {
    action: 'resume-import',
    title: '林予安 · 主简历',
    text: '# 林予安\n\n## 工作经历\n- 优化 Kubernetes GPU 调度器延迟降低 35%。\n',
  })

  const picker = await callGet('inspector?view=picker')
  assert.equal(picker.status, 200)
  assert.equal(picker.data.jobs.length, 1)
  assert.equal(picker.data.resumes.length, 1)
  const jobId = picker.data.jobs[0].id

  // All 5 model tools MUST refuse with zero payload when sendToModel=false
  for (const name of [
    'career_broker_list_focus_jobs',
    'career_broker_compare_jobs',
    'career_broker_note_job_fact',
    'career_broker_read_jd_span',
    'career_broker_inspect_resume',
    'career_broker_propose_resume_edits',
    'career_broker_propose_progress',
    'career_broker_read_market_insights',
  ]) {
    const tool = registeredTools.get(name)
    assert.ok(tool, `Expected tool ${name} to be registered`)
    await assert.rejects(
      () => tool.execute({ jobIds: [jobId], jobId }),
      /sendToModel=false/,
    )
  }

  // Meanwhile local right sidebar snapshot works completely locally without touching LLM!
  const snap = await callGet('inspector?view=snapshot&intent=jobs')
  assert.equal(snap.status, 200)
  assert.equal(snap.data.jobs.items[0].company, 'AcmeCloud')
  assert.equal(snap.data.jobs.items[0].salaryHint, '45-65K')
})

test('v0.2.0 picker ranking, exact-selection compare_jobs, and receipt-note / private-evidence isolation', async t => {
  const { dir, registeredTools, callGet, callPost } = await mountHostFixture(t, { sendToModel: true })

  // Add 3 jobs: J1 normal active, J2 will receive a receipt, J3 will be pinned
  await callPost('action', {
    action: 'job-add',
    jobs: [
      { company: 'Alpha', title: 'Role A', location: 'Beijing', url: 'https://alpha.example/a', jd: 'Alpha JD text only 要求分布式系统与 Go 编程' },
      { company: 'Beta', title: 'Role B', location: 'Shanghai', url: 'https://beta.example/b', jd: 'Beta JD text only 要求 GPU 虚拟化与 CUDA 优化' },
      { company: 'Gamma', title: 'Role C', location: 'Shenzhen', url: 'https://gamma.example/c', jd: 'Gamma JD secret phrase DO_NOT_LEAK_GAMMA' },
    ],
  })
  const allPicker = await callGet('inspector?view=picker')
  const byTitle = new Map(allPicker.data.jobs.map(j => [j.title, j]))
  const jA = byTitle.get('Role A').id
  const jB = byTitle.get('Role B').id
  const jC = byTitle.get('Role C').id

  // Pin Role A, record a private receipt note on Role B
  const pinRes = await callPost('inspector-action', { type: 'pin-job', jobId: jA, pinned: true })
  assert.equal(pinRes.status, 200)
  const recRes = await callPost('action', {
    action: 'receipt',
    receipt: {
      id: 'rec-b-1',
      opportunityId: jB,
      type: 'interview_invited',
      round: '一面',
      occurredAt: '2030-01-01T10:00:00Z',
      source: 'manual',
      confirmed: true,
      evidence: 'PRIVATE_HR_SALARY_NOTES_SECRET_999',
    },
  })
  assert.equal(recRes.status, 200)

  // Mark Role C closed in control.json? Wait: verify pinned sorts first, progress second!
  const sortedPicker = await callGet('inspector?view=picker')
  assert.equal(sortedPicker.data.jobs[0].id, jA, 'Pinned job should sort first')
  assert.equal(sortedPicker.data.jobs[1].id, jB, 'Job with receipt progress should sort ahead of plain discovered jobs')

  // Seed 2 evidence items: one private (shareable=false), one public shareable
  await callPost('action', { action: 'mode', mode: 'observe' })
  await callPost('action', { action: 'sources', sources: [{ id: 'manual', projects: ['personal'] }] })
  await callPost('action', {
    action: 'intake',
    type: 'evidence',
    data: { title: 'PRIVATE_EV_DO_NOT_LEAK', text: 'Internal salary dispute details SECRET_EVIDENCE' },
  })
  // Default manual intake evidence has status=pending, shareable=false -> must NEVER leak
  await callPost('action', {
    action: 'resume-import',
    title: 'Master',
    text: '# Candidate\n\n## Experience\n- Built scheduler reducing tail latency by 30%.\n',
  })

  const inspectRaw = await registeredTools.get('career_broker_inspect_resume').execute({})
  assert.doesNotMatch(inspectRaw, /PRIVATE_EV_DO_NOT_LEAK/)
  assert.doesNotMatch(inspectRaw, /SECRET_EVIDENCE/)

  // Compare strictly J1 & J2 — must NOT include Gamma or private receipt note!
  const compareRaw = await registeredTools.get('career_broker_compare_jobs').execute({
    jobIds: [jA, jB],
    criteria: '成长优先',
    verdict: 'Role B 已约面且贴合 GPU 方向',
    rows: [
      { jobId: jA, fit: '备选', highlight: '分布式匹配', gap: '暂无', quote: '分布式系统' },
      { jobId: jC, fit: '幽灵串单', highlight: '不该出现', gap: '', quote: '' },
    ],
  })
  assert.doesNotMatch(compareRaw, /DO_NOT_LEAK_GAMMA/)
  assert.doesNotMatch(compareRaw, /幽灵串单/)
  assert.doesNotMatch(compareRaw, /PRIVATE_HR_SALARY_NOTES_SECRET_999/)

  const jdSpan = await registeredTools.get('career_broker_read_jd_span').execute({ jobId: jB })
  assert.doesNotMatch(jdSpan, /PRIVATE_HR_SALARY_NOTES_SECRET_999/)
  assert.match(jdSpan, /CUDA 优化/)

  const snap = await callGet('inspector?view=snapshot&intent=jobs')
  assert.deepEqual(snap.data.jobs.items.map(i => i.id), [jA, jB])
  assert.equal(snap.data.jobs.verdict, 'Role B 已约面且贴合 GPU 方向')
  void dir
})

test('career_broker_propose_progress enforces sendToModel, validates milestone fields, stages pending intake, and advances stage only on confirm', async t => {
  const gateOff = await mountHostFixture(t, { sendToModel: false })
  await gateOff.callPost('action', {
    action: 'job-add',
    job: { company: 'GateCo', title: 'Infra', url: 'https://jobs.example.invalid/gate' },
  })
  const gateState = await gateOff.callGet('state')
  const gateJobId = gateState.data.opportunities[0].id
  await assert.rejects(
    () => gateOff.registeredTools.get('career_broker_propose_progress').execute({
      opportunityId: gateJobId,
      type: 'application_submitted',
      evidence: '已投递官网',
      material: '主简历',
    }),
    /sendToModel=false/,
  )

  const { registeredTools, callGet, callPost } = await mountHostFixture(t, { sendToModel: true })
  await callPost('action', {
    action: 'job-add',
    job: { company: 'Nimbus', title: 'GPU Infra', url: 'https://jobs.example.invalid/nimbus' },
  })
  const st0 = await callGet('state')
  const jobId = st0.data.opportunities[0].id
  assert.equal(st0.data.opportunities[0].stage, 'discovered')

  // Missing required round on interview_completed must fail validation before staging
  await assert.rejects(
    () => registeredTools.get('career_broker_propose_progress').execute({
      opportunityId: jobId,
      type: 'interview_completed',
      evidence: '二面完了',
    }),
    /interview round/i,
  )

  const staged = JSON.parse(await registeredTools.get('career_broker_propose_progress').execute({
    opportunityId: jobId,
    type: 'interview_completed',
    round: '二面',
    evidence: '二面刚结束，整体顺畅',
  }))
  assert.ok(staged.intakeId)
  assert.equal(staged.type, 'interview_completed')

  // Opportunity stage must NOT mutate until explicit confirmation
  const stAfterStage = await callGet('state')
  assert.equal(stAfterStage.data.opportunities[0].stage, 'discovered')
  assert.equal(stAfterStage.data.intakes.length, 1)
  assert.equal(stAfterStage.data.intakes[0].status, 'pending')

  const confirmed = await callPost('action', { action: 'accept-intake', id: staged.intakeId })
  assert.equal(confirmed.status, 200)
  const stAfterAccept = await callGet('state')
  assert.equal(stAfterAccept.data.intakes.length, 0)
  assert.equal(stAfterAccept.data.opportunities[0].stage, 'interview_completed')
})

test('v0.2.0 resume proposal enforces fact-guard, baseline conflict 409, selective apply, and 1-click undo', async t => {
  const { registeredTools, callGet, callPost } = await mountHostFixture(t, { sendToModel: true })

  await callPost('action', {
    action: 'resume-import',
    title: '主简历',
    text: '# 林予安\n\n## 工作经历\n- 负责分布式训练调度，将集群 GPU 利用率提升至 72%。\n- 主导研发推理服务弹性扩缩容模块。\n',
  })

  const inspected = JSON.parse(await registeredTools.get('career_broker_inspect_resume').execute({}))
  assert.ok(inspected.baseHash)

  // Stage 2 edits: one truthful wording polish + one fabricated new percentage "提升至 99%" -> guard must reject #2!
  const stageRes = JSON.parse(await registeredTools.get('career_broker_propose_resume_edits').execute({
    resumeId: inspected.resumeId,
    baseHash: inspected.baseHash,
    summary: '突出 GPU 调度与扩缩容贡献',
    edits: [
      {
        originalLine: '- 主导研发推理服务弹性扩缩容模块。',
        proposedLine: '主导设计与落地推理服务弹性扩缩容模块，提升资源交付稳定性。',
        reason: '对齐岗位交付职责表达',
      },
      {
        originalLine: '- 负责分布式训练调度，将集群 GPU 利用率提升至 72%。',
        proposedLine: '负责分布式训练调度，将集群 GPU 利用率提升至 99% 并节省 500 万成本。',
        reason: '夸大指标（应被事实护栏拦截）',
      },
    ],
  }))
  assert.equal(stageRes.acceptedCount, 1)
  assert.equal(stageRes.rejectedCount, 1)

  const snapAfterStage = await callGet('inspector?view=snapshot&intent=resume')
  assert.equal(snapAfterStage.data.jobs, null, 'intent=resume must skip redundant jobs snapshot')
  assert.equal(snapAfterStage.data.pendingProposal.items.length, 1)
  assert.equal(snapAfterStage.data.pendingProposal.rejected.length, 1)
  const proposalId = snapAfterStage.data.pendingProposal.id

  // Concurrent MD edit conflict must return 409 REVISION_CHANGED for both wrong hash AND empty baseHash
  const emptyHashMd = await callPost('inspector-action', {
    type: 'save-resume-md',
    resumeId: inspected.resumeId,
    baseHash: '',
    text: '# 林予安\n\n## 工作经历\n- 空 hash 覆盖测试。\n',
  })
  assert.equal(emptyHashMd.status, 409)
  assert.equal(emptyHashMd.data.code, 'REVISION_CHANGED')

  const staleMd = await callPost('inspector-action', {
    type: 'save-resume-md',
    resumeId: inspected.resumeId,
    baseHash: 'stale_wrong_hash_00',
    text: '# 林予安\n\n## 工作经历\n- 并发修改冲突测试。\n',
  })
  assert.equal(staleMd.status, 409)
  assert.equal(staleMd.data.code, 'REVISION_CHANGED')

  // Explicit empty selectedIds must fail rather than silently applying all checked items
  const emptySelectApply = await callPost('inspector-action', {
    type: 'apply-proposal',
    proposalId,
    selectedIds: [],
    baseHash: inspected.baseHash,
  })
  assert.notEqual(emptySelectApply.status, 200)
  assert.match(String(emptySelectApply.data?.error || ''), /至少勾选/)

  // Apply proposal cleanly
  const applied = await callPost('inspector-action', {
    type: 'apply-proposal',
    proposalId,
    baseHash: inspected.baseHash,
  })
  assert.equal(applied.status, 200)
  assert.equal(applied.data.result.appliedCount, 1)

  const afterApply = await callGet('inspector?view=snapshot&intent=resume')
  assert.match(afterApply.data.resume.text, /提升资源交付稳定性/)
  assert.equal(afterApply.data.pendingProposal, null)
  assert.ok(afterApply.data.lastUndo)

  // Undo last apply restores exact original text; stale undo after another MD save returns 409
  const undone = await callPost('inspector-action', {
    type: 'undo-resume',
    resumeId: afterApply.data.resume.id,
  })
  assert.equal(undone.status, 200)
  const afterUndo = await callGet('inspector?view=snapshot&intent=resume')
  assert.match(afterUndo.data.resume.text, /- 主导研发推理服务弹性扩缩容模块。/)

  // Explicit forceOverwrite save creates a new undoable revision, then external in-place autosave blocks stale undo with 409
  const autoDraft = await callPost('action', {
    action: 'resume-revise',
    id: afterUndo.data.resume.id,
    autoSaved: true,
    text: '# 林予安\n\n## 工作经历\n- 自动保存草稿初版。\n',
  })
  assert.equal(autoDraft.status, 200)
  const autoId = autoDraft.data.result.id
  const forced = await callPost('inspector-action', {
    type: 'save-resume-md',
    resumeId: autoId,
    baseHash: '',
    forceOverwrite: true,
    text: '# 林予安\n\n## 工作经历\n- 确认强制覆盖第一版。\n',
  })
  assert.equal(forced.status, 200)
  const secondEdit = await callPost('inspector-action', {
    type: 'save-resume-md',
    resumeId: forced.data.result.resumeId,
    baseHash: forced.data.result.baseHash,
    text: '# 林予安\n\n## 工作经历\n- 新一轮已保存编辑。\n',
  })
  assert.equal(secondEdit.status, 200)
  await callPost('action', {
    action: 'resume-revise',
    id: secondEdit.data.result.resumeId,
    inPlace: true,
    autoSaved: true,
    text: '# 林予安\n\n## 工作经历\n- 外部会话新增内容。\n',
  })
  const staleUndo = await callPost('inspector-action', {
    type: 'undo-resume',
    resumeId: secondEdit.data.result.resumeId,
  })
  assert.equal(staleUndo.status, 409)
  assert.equal(staleUndo.data.code, 'REVISION_CHANGED')

  // Rejecting an imported resume prevents both snapshot fallback AND model tool preview
  const rej = await callPost('action', { action: 'resume-review', id: secondEdit.data.result.resumeId, decision: 'reject' })
  assert.equal(rej.status, 200)
  await assert.rejects(
    () => registeredTools.get('career_broker_inspect_resume').execute({ resumeId: secondEdit.data.result.resumeId }),
  )
})

test('v0.2.0 Regressions: commit() version bump, picker resume query filter, en localization, and mid-flight sendToModel abort', async t => {
  const { callGet, callPost } = await mountHostFixture(t, { sendToModel: true })
  const v0 = (await callGet('inspector?view=version')).data.version

  await callPost('action', {
    action: 'job-add',
    jobs: [
      { company: 'ZebraSys', title: 'Systems', url: 'https://zebra.example/1', jd: 'Distributed storage' },
      { company: 'OtherCo', title: 'Backend', url: 'https://other.example/2', jd: 'API gateway' },
    ],
  })
  const v1 = (await callGet('inspector?view=version')).data.version
  assert.ok(v1 > v0, 'commit() in host.mjs MUST bump inspector version on job-add')

  await callPost('action', { action: 'resume-import', title: 'Zebra Tailored Master', text: '# Zebra Candidate\n- Optimized cache.\n' })
  await callPost('action', { action: 'resume-import', title: 'Alpha Generic Resume', text: '# Alpha Candidate\n- Built APIs.\n' })

  const enPicker = await callGet('inspector?view=picker&q=zebra', { 'x-career-locale': 'en' })
  assert.equal(enPicker.data.jobs.length, 1)
  assert.equal(enPicker.data.jobs[0].stageLabel, 'New', 'EN picker stageLabel must reuse locale stage dictionary')
  assert.equal(enPicker.data.resumes.length, 1, 'picker q=zebra must filter resumes as well')
  assert.equal(enPicker.data.resumes[0].title, 'Zebra Tailored Master')

  const enSnap = await callGet('inspector?view=snapshot&intent=jobs', { 'x-career-locale': 'en' })
  assert.equal(enSnap.data.resume, null, 'intent=jobs must skip redundant resume build')
  assert.ok(enSnap.data.jobs.items[0].missingFlags.includes('Salary unlisted'))
  assert.ok(enSnap.data.jobs.items[0].missingFlags.includes('JD incomplete'))

  const resSnap = await callGet('inspector?view=snapshot&intent=resume')
  assert.ok(Array.isArray(resSnap.data.templates) && resSnap.data.templates.length >= 18, 'resume snapshot exposes all 18 local templates')
  const appRes = await callPost('inspector-action', {
    type: 'update-appearance',
    resumeId: resSnap.data.resume.id,
    template: 'azurill',
    style: { accent: '#0f766e', font: 'sans', density: 'compact' },
  })
  assert.equal(appRes.status, 200)
  const afterApp = await callGet('inspector?view=snapshot&intent=resume')
  assert.equal(afterApp.data.resume.template, 'azurill')
  assert.equal(afterApp.data.resume.style.accent, '#0f766e')

  // Mid-flight sendToModel=false revocation AND OFF->ON epoch flip must abort before returning text or staging proposal
  let allowed = true
  let gateEpoch = 1
  let stagedCount = 0
  let releaseRead
  const deferredRead = new Promise(resolve => { releaseRead = resolve })
  const registered = new Map()
  const disposeTools = registerWorkbenchDshTools({
    ctx: {},
    optionalService: name => name === 'tools' ? { register: def => { registered.set(def.name, def); return () => {} } } : null,
    getControl: () => ({ config: { sendToModel: allowed } }),
    isSendToModelAllowed: () => allowed,
    getGateEpoch: () => gateEpoch,
    store: { summary: async () => ({ evidence: [] }) },
    inspector: {
      selectResumeInView() {},
      buildResumeSnapshot: async () => {
        await deferredRead
        return { version: 2, resume: { id: 'r1', title: 'R', status: 'pending', baseHash: 'h1', text: 'SECRET' } }
      },
      stageResumeProposal: async ({ beforeCommit }) => {
        await deferredRead
        beforeCommit?.()
        stagedCount += 1
        return { version: 3, proposal: { id: 'p1', resumeId: 'r1', rejected: [] }, acceptedCount: 1, rejectedCount: 0 }
      },
    },
    getLocale: () => 'en',
  })
  t.after(() => disposeTools())

  const inFlight = registered.get('career_broker_inspect_resume').execute({})
  const inFlightPropose = registered.get('career_broker_propose_resume_edits').execute({
    resumeId: 'r1',
    baseHash: 'h1',
    edits: [{ originalLine: '- a', proposedLine: 'b' }],
  })
  allowed = false
  gateEpoch += 1
  allowed = true // Simulated OFF->ON toggle mid-flight
  gateEpoch += 1
  releaseRead()
  await assert.rejects(() => inFlight, /privacy gate changed|sendToModel=false/)
  await assert.rejects(() => inFlightPropose, /privacy gate changed|sendToModel=false/)
  assert.equal(stagedCount, 0, 'Aborted propose_resume_edits must NEVER stage proposal into sidebar')
})

async function bundleBridgeModuleForTest(t, css = '.ca-sb-turn-cards{display:flex}') {
  const { build } = await import('esbuild')
  const { fileURLToPath, pathToFileURL } = await import('node:url')
  const buildDir = await mkdtemp(join(tmpdir(), 'niuma-bridge-test-'))
  t.after(() => rm(buildDir, { recursive: true, force: true }))
  const outFile = join(buildDir, 'bridge.mjs')
  await build({
    entryPoints: [fileURLToPath(new URL('../client/dsh-native-bridge.jsx', import.meta.url))],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile: outFile,
    loader: { '.svg': 'dataurl' },
    define: { __CAREER_AGENT_CSS__: JSON.stringify(css) },
    plugins: [{
      name: 'mock-host-libs',
      setup(b) {
        b.onResolve({ filter: /^(react|react\/jsx-runtime|react-dom|@deepseek-ai\/dsh-client-ui-primitives)$/ }, args => ({
          path: args.path,
          namespace: 'mock-lib',
        }))
        b.onResolve({ filter: /vendor\/reactive-resume-editor\/editor\.bundle\.js$/ }, args => ({
          path: args.path,
          namespace: 'mock-editor',
        }))
        b.onLoad({ filter: /.*/, namespace: 'mock-editor' }, () => ({
          contents: 'export const createResumeEditor = () => ({ destroy() {} }); export const directionStyles = ""; export const requiresMarkdownSource = () => false;',
          loader: 'js',
        }))
        b.onLoad({ filter: /.*/, namespace: 'mock-lib' }, args => {
          if (args.path === 'react') {
            return {
              contents: `
                export const createElement = (type, props, ...children) => ({ type, props: props || {}, children })
                export const Fragment = Symbol('Fragment')
                export const useState = init => [typeof init === 'function' ? init() : init, () => {}]
                export const useEffect = fn => { globalThis.__bridgeEffects?.push(fn) }
                export const useLayoutEffect = () => {}
                export const useMemo = fn => fn()
                export const useRef = v => ({ current: v })
                export const useCallback = fn => fn
                export const useId = () => 'id1'
                export const useImperativeHandle = () => {}
                export const createContext = v => ({ Provider: ({ children }) => children, _default: v })
                export const useContext = c => c?._default
                export default { createElement, Fragment, useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useId, useImperativeHandle, createContext, useContext }
              `,
              loader: 'js',
            }
          }
          if (args.path === 'react/jsx-runtime') {
            return {
              contents: `
                export const Fragment = Symbol('Fragment')
                export const jsx = (type, props) => ({ type, props: props || {} })
                export const jsxs = jsx
                export const jsxDEV = jsx
              `,
              loader: 'js',
            }
          }
          if (args.path === 'react-dom') {
            return { contents: 'export const createPortal = (node) => node', loader: 'js' }
          }
          return {
            contents: 'export const Button = () => null; export const Switch = () => null; export const Checkbox = () => null; export const UserMessageBubble = () => null; export const writeClipboard = async () => {}; export const SegmentedControl = () => null; export const FishLogo = () => null; export const Tag = () => null; export const useDismissOnOutsidePointer = () => {}; export const useModalLayer = () => {}; export const DshModal = () => null; export const DshBadge = () => null; export const TextShimmer = () => null; export const StateDot = () => null; export const ShortcutKeys = () => null; export const FenceCodeBlock = () => null; export const MarkdownDelegateProvider = () => null; export const MarkdownText = () => null; export const useClipboardCopy = () => ({ copied: false, copy() {} }); export const DisclosureRow = () => null; export default {}',
            loader: 'js',
          }
        })
      },
    }],
  })
  return import(pathToFileURL(outFile).href)
}

test('v0.2.0 client DSH native bridge matches 0.2.3 contracts and degrades cleanly on minimal ctx', async t => {
  const {
    installDshNativeBridge,
    formatJobMention,
    formatResumeMention,
    parseWorkbenchMentions,
    summarizeTurnArtifacts,
  } = await bundleBridgeModuleForTest(t)

  // Mention grammar round-trips cleanly via canonical bridge exports
  const jmStr = formatJobMention({ id: 'job-123', company: 'Acme [AI]', title: 'Senior Infra (GPU)' })
  const rmStr = formatResumeMention({ id: 'res-456', title: '张三 · 主简历' })
  assert.equal(jmStr, '@[Acme AI · Senior Infra GPU](niuma-job:job-123)')
  assert.equal(rmStr, '@[张三 · 主简历](niuma-resume:res-456)')
  assert.deepEqual(parseWorkbenchMentions(`请对比 ${jmStr} 并调整 ${rmStr}`).map(x => [x.kind, x.id]), [
    ['niuma-job', 'job-123'],
    ['niuma-resume', 'res-456'],
  ])
  assert.deepEqual(
    summarizeTurnArtifacts([
      { callId: 'c1', intent: 'resume', count: 0, hasWorkbenchMeta: true },
      { callId: 'c2', intent: 'jobs', count: 0, hasWorkbenchMeta: true },
    ]),
    [{ callId: 'c2', intent: 'jobs', count: 0, hasWorkbenchMeta: true, syncOnly: true }],
  )

  // 1) Minimal 0.2.2-rc.5 ctx (no inject, no sidebarRight) -> zero throws
  const offMinimal = installDshNativeBridge({})
  assert.equal(typeof offMinimal, 'function')
  offMinimal()

  // 2) Full DSH 0.2.3-alpha.3 contract verification (including workbench CSS head injection)
  const injectedStyles = []
  const prevDoc = globalThis.document
  globalThis.document = {
    head: {
      querySelector: sel => injectedStyles.find(s => sel.includes('data-niuma-css')) || null,
      appendChild: el => { injectedStyles.push(el) },
    },
    createElement: tag => ({
      tag,
      attrs: {},
      textContent: '',
      setAttribute(k, v) { this.attrs[k] = v },
      remove() { const idx = injectedStyles.indexOf(this); if (idx >= 0) injectedStyles.splice(idx, 1) },
    }),
  }
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document
    else globalThis.document = prevDoc
  })
  const registeredTabs = []
  const registeredSlots = new Map()
  const registeredCmds = []
  const registeredSources = []
  const registeredRules = []
  const registeredEvents = []
  const openedTabs = []
  const insertedRefs = []
  const insertCallOrder = []
  let draftText = ''
  let mountedSession = 'sess-active'

  const fakeServices = {
    sidebarRight: {
      mounted: { getSnapshot: () => mountedSession },
      openTab(kind, opts) { openedTabs.push({ kind, opts }) },
    },
    layout: { selectPanel() {} },
    sessions: {
      binding: sid => ({ ctx: { sid } }),
    },
    conversation: {
      input: {
        requestDraftInitialization: (_binding, opts) => {
          insertCallOrder.push(`init:${opts?.whenDraftExists || ''}`)
          if (opts?.whenDraftExists === 'replace') insertedRefs.length = 0
          draftText = opts?.prompt || ''
          return 'initialized'
        },
        for: () => ({
          state: { getSnapshot: () => ({ draft: draftText, occurrences: [] }) },
          canInsertReferences: () => true,
          addReferences: refs => { insertCallOrder.push('addReferences'); insertedRefs.push(...refs); return true },
          focus() {},
        }),
      },
    },
    sidebarRightTabs: {
      register: def => { registeredTabs.push(def); return () => {} },
    },
    slots: {
      inject: (_slot, factory) => factory(),
      register: (meta, comp) => { registeredSlots.set(`${meta.name}:${meta.key || meta.id}`, { meta, comp }); return () => {} },
    },
    commandUi: {
      register: cmd => { registeredCmds.push(cmd); return () => {} },
    },
    inputTriggers: {
      registerSource: src => { registeredSources.push(src); return () => {} },
    },
    uiConversation: {
      userText: { register: rule => { registeredRules.push(rule); return () => {} } },
      events: { register: def => { registeredEvents.push(def); return () => {} } },
      binding: b => ({
        target: () => ({
          getSnapshot: () => ({
            nodes: {
              turnDataSource: () => ({
                getSnapshot: () => [{ callId: `call-${b?.ctx?.sid || 'x'}`, intent: 'resume', count: 2 }],
                subscribe: () => () => {},
              }),
            },
          }),
        }),
      }),
    },
  }
  const fullCtx = {
    get: k => fakeServices[k] ?? null,
    inject(_deps, fn) { return fn(fakeServices) },
  }

  const dispose = installDshNativeBridge(fullCtx)
  assert.equal(injectedStyles.length, 1, 'installDshNativeBridge MUST inject workbench stylesheet into document.head')
  assert.match(injectedStyles[0].textContent, /\.ca-sb-turn-cards/)
  assert.equal(registeredTabs.length, 1, 'DSH right sidebar MUST register one unified Niuma Broker workbench tab')
  assert.equal(registeredTabs[0].id, 'dsh-niuma-broker/workbench')
  assert.equal(registeredTabs[0].kind, 'niuma-workbench')
  assert.equal(registeredTabs[0].priority, 'extension')
  assert.ok(Array.isArray(registeredTabs[0].guide) && registeredTabs[0].guide.length === 1)
  assert.ok(registeredSlots.has('sidebar.right.pane.tab:dsh-niuma-broker/workbench'))
  assert.equal(registeredCmds.length, 0)
  assert.equal(registeredSources.length, 1)
  assert.equal(registeredRules.length, 1)
  assert.equal(registeredEvents.length, 1)

  assert.equal(registeredSlots.has('conversation.hero.frame:dsh-niuma-broker/picker'), false)

  // Native DSH 0.2.3 tool/call + tool/result (id at data.message.source.callId, error skipped)
  const evDef = registeredEvents[0]
  assert.equal(evDef.match({ type: 'tool/call', data: { callId: 'c-100', name: 'career_broker_compare_jobs' } }), null)
  const matched = evDef.match({
    type: 'tool/result',
    data: { message: { source: { callId: 'c-100' }, isError: false } },
  })
  assert.deepEqual(matched, { id: 'c-100', role: 'start' })
  const started = evDef.start({ id: 'c-100' }, { event: { type: 'tool/result', data: { message: { source: { callId: 'c-100' } } } } })
  assert.equal(started.callId, 'c-100')
  assert.equal(started.intent, 'jobs')
  assert.equal(evDef.match({
    type: 'tool/result',
    data: { message: { source: { callId: 'c-100' }, isError: true } },
  }), null)

  // Verify UserTextNodeProps ({ node: { data }, raw }) rendering
  const chipReg = registeredSlots.get('conversation.user.text.node:niuma-workbench')
  assert.ok(chipReg)
  const mentionRaw = formatJobMention({ id: 'job_99', company: 'Acme', title: 'SRE' })
  const chipVnode = chipReg.comp({
    node: { data: { kind: 'niuma-job', entityId: 'job_99', label: 'Acme · SRE', raw: mentionRaw } },
    raw: mentionRaw,
  })
  assert.equal(chipVnode.type, 'button')
  const chipChildren = chipVnode.children ?? chipVnode.props?.children ?? []
  const textSpan = (Array.isArray(chipChildren) ? chipChildren : [chipChildren]).find(c => c?.type === 'span')
  assert.equal(textSpan?.props?.className, 'ca-sb-inline-chip-text')
  assert.equal(textSpan?.children?.[0] ?? textSpan?.props?.children, 'Acme · SRE')

  // Verify turnTail auto-open only fires when sidebarRight.mounted === sessionId
  const tailReg = registeredSlots.get('conversation.chat.turnTail:dsh-niuma-broker/workbench-tail')
  assert.ok(tailReg)
  globalThis.__bridgeEffects = []
  tailReg.comp({ turn: { turn: 1 }, sessionId: 'sess-other' })
  for (const fx of globalThis.__bridgeEffects.splice(0)) fx()
  assert.equal(openedTabs.length, 0, 'Inactive background session must NOT steal Right Sidebar')

  tailReg.comp({ turn: { turn: 1 }, sessionId: 'sess-active' })
  for (const fx of globalThis.__bridgeEffects.splice(0)) fx()
  assert.equal(openedTabs.length, 1)
  assert.equal(openedTabs[0].kind, 'niuma-workbench')
  assert.equal(openedTabs[0].opts?.params?.tab, 'resume')

  // Behavioral check: summarizeTurnArtifacts collapses Screenshot-1 7-call burst into 1 crisp card
  const sevenCalls = [
    { callId: 'c1', intent: 'jobs', count: 0, hasWorkbenchMeta: false },
    { callId: 'c2', intent: 'resume', count: 0, hasWorkbenchMeta: false },
    { callId: 'c3', intent: 'jobs', count: 0, hasWorkbenchMeta: false },
    { callId: 'c4', intent: 'jobs', count: 0, hasWorkbenchMeta: false },
    { callId: 'c5', intent: 'jobs', count: 0, hasWorkbenchMeta: false },
    { callId: 'c6', intent: 'jobs', count: 0, hasWorkbenchMeta: false },
    { callId: 'c7', intent: 'jobs', count: 3, hasWorkbenchMeta: true },
  ]
  const deduped = summarizeTurnArtifacts(sevenCalls)
  assert.equal(deduped.length, 1)
  assert.equal(deduped[0].callId, 'c7')
  assert.equal(deduped[0].count, 3)

  const passiveOnly = summarizeTurnArtifacts(sevenCalls.slice(0, 3))
  assert.equal(passiveOnly.length, 1)
  assert.equal(passiveOnly[0].syncOnly, true)
  assert.equal(passiveOnly[0].callId, 'c3')

  // Batched staged-jobs calls in one turn accumulate total job count
  assert.deepEqual(
    summarizeTurnArtifacts([
      { callId: 'c1', intent: 'jobs', action: 'staged-jobs', count: 3 },
      { callId: 'c2', intent: 'jobs', action: 'staged-jobs', count: 4 },
    ]),
    [{ callId: 'c2', intent: 'jobs', action: 'staged-jobs', count: 7 }],
  )

  // Job-note turn card survives alongside compare_jobs in the same turn
  const withJobNote = summarizeTurnArtifacts([
    { callId: 'c1', intent: 'jobs', count: 2, hasWorkbenchMeta: true },
    { callId: 'c2', intent: 'jobs', action: 'job-note', jobId: 'j1', summaryText: '薪资 35k×15', count: 1, hasWorkbenchMeta: true },
  ])
  assert.equal(withJobNote.length, 2)
  assert.equal(withJobNote[1].action, 'job-note')

  // Historical compare_jobs meta preserves jobIds/verdict and replays via userInitiated open even across sessions
  const cmpStart = evDef.start({ id: 'c-cmp' }, {
    event: {
      data: {
        name: 'career_broker_compare_jobs',
        meta: {
          niumaWorkbench: true,
          intent: 'jobs',
          jobIds: ['job_a', 'job_b', 'job_c'],
          count: 3,
          verdict: '选 A 更稳',
          criteria: '看现金流与确定性',
          watchouts: ['B 含股票画饼'],
        },
      },
    },
  })
  assert.deepEqual(cmpStart.jobIds, ['job_a', 'job_b', 'job_c'])
  assert.equal(cmpStart.verdict, '选 A 更稳')

  // Verify guide uses sculpted Niuma Broker emblem (BrokerGuideIcon / BrokerBrandEmblem) rather than briefcase icon
  const tabReg = Array.from(registeredTabs.values())[0]
  assert.equal(typeof tabReg?.guide?.[0]?.icon, 'function')

  // Verify onSendPrompt initializes draft BEFORE addReferences so replace never wipes the job mention chip
  const paneReg = registeredSlots.get('sidebar.right.pane.tab:dsh-niuma-broker/workbench')
  const paneTree = paneReg.comp({ sessionId: 'sess-active' })
  const wbNode = (Array.isArray(paneTree.children) ? paneTree.children : [paneTree.children]).find(c => typeof c?.type === 'function')
  assert.ok(wbNode?.props?.onSendPrompt)
  wbNode.props.onSendPrompt({
    job: { id: 'bd-1', company: '字节跳动', title: '混部调度研发工程师' },
    prompt: '这个岗的薪资是 ',
  })
  assert.deepEqual(insertCallOrder, ['init:replace', 'addReferences'])
  assert.equal(draftText, '这个岗的薪资是')
  assert.equal(insertedRefs.length, 1)
  assert.equal(insertedRefs[0].ref, '@[字节跳动 · 混部调度研发工程师](niuma-job:bd-1)')

  dispose()
  assert.equal(injectedStyles.length, 0, 'dispose MUST clean up injected workbench stylesheet')
})

test('Round 1 regressions: jd-highlight intel normalization, editor/export contracts, and Studio CSS specificity', async () => {
  const { createHostInspector } = await import('../src/host-inspector.mjs')
  const { normalizeJobIntelOutput } = await import('../src/jd-highlight.mjs')
  const { readFileSync } = await import('node:fs')

  const jdText = '负责千卡集群 Kubernetes 调度架构设计。\n熟悉 CUDA/NCCL 并具备分布式推理优化经验。\n加分项：开源调度器核心贡献者。'
  const produced = normalizeJobIntelOutput({
    roleRealism: '偏核心系统架构岗，强调集群稳定性与推理吞吐。',
    verdict: '高度匹配你近三年的集群调度与推理性能背景。',
    insights: [
      { kind: 'edge', basis: 'stated', quote: 'Kubernetes 调度架构', reading: '直击你的 K8s 调度主线' },
      { kind: 'gap', basis: 'stated', quote: 'CUDA/NCCL', reading: '需补强底层通信定量指标' },
    ],
    riskNotes: [
      { term: '千卡集群', meaning: '大概率含深夜故障 on-call', question: '值班轮转频次如何？' },
    ],
  }, jdText)

  const inspector = createHostInspector({
    store: { summary: async () => ({ resumes: [] }) },
    getControl: () => ({
      opportunities: [{
        id: 'opp-intel-1',
        company: 'Acme Cloud',
        title: 'AI Infra Engineer',
        location: 'Shanghai',
        url: 'https://acme.example.com/jobs/1',
        jd: jdText,
      }],
      intels: [{ opportunityId: 'opp-intel-1', ...produced }],
      receipts: [],
      jobFeedback: [],
    }),
  })

  const snap = await inspector.readView(new URL('http://local/inspector?view=snapshot&intent=jobs'), 'zh')
  const intel = snap.jobs?.items?.[0]?.intel
  assert.ok(intel, 'jobs snapshot must include intel summary')
  assert.match(intel.lead, /高度匹配/)
  assert.equal(intel.insights.length, 2)
  assert.equal(intel.insights[0].label, '直击你的 K8s 调度主线')
  assert.equal(intel.riskNotes.length, 1)
  assert.equal(intel.riskNotes[0], '千卡集群：大概率含深夜故障 on-call')
  assert.ok(!intel.riskNotes[0].includes('[object Object]'))

  // Fallback to highlights-only + empty verdict when roleRealism is missing
  const inspector2 = createHostInspector({
    store: { summary: async () => ({ resumes: [] }) },
    getControl: () => ({
      opportunities: [{ id: 'opp-intel-2', company: 'Beta', title: 'SRE', jd: jdText }],
      intels: [{ opportunityId: 'opp-intel-2', roleRealism: '', verdict: '', insights: [], highlights: ['强分布式经验'] }],
      receipts: [],
      jobFeedback: [],
    }),
  })
  const snap2 = await inspector2.readView(new URL('http://local/inspector?view=snapshot&intent=jobs'), 'zh')
  assert.deepEqual(snap2.jobs?.items?.[0]?.intel?.highlights, ['强分布式经验'])

  // Studio CSS specificity rules beat generic .ca-page form rules
  const css = readFileSync(new URL('../client/styles/09-sidebar-workbench.css', import.meta.url), 'utf8')
  assert.match(css, /\.ca-page\.ca-in-sidebar\s+\.ca-header\b/)
  assert.doesNotMatch(css, /\.ca-sb-picker\b/)
  assert.match(css, /\.ca-spotlight-box\b/)

  // Unified sidebar hosts full Panel + InspectorBridgeStrip cleanly
  const wbSrc = readFileSync(new URL('../client/SidebarWorkbench.jsx', import.meta.url), 'utf8')
  const indexSrc = readFileSync(new URL('../client/index.jsx', import.meta.url), 'utf8')
  assert.match(wbSrc, /InspectorBridgeStrip/)
  assert.match(wbSrc, /renderFullPanel/)
  assert.match(wbSrc, /apply-proposal/)
  assert.match(indexSrc, /NiumaEntryRedirect/)
  assert.match(indexSrc, /ca-in-sidebar/)

  // host-inspector prepare-export enforces store.exportResume approval check (blocks revoked resumes)
  const inspector3 = createHostInspector({
    store: {
      summary: async () => ({ resumes: [] }),
      exportResume: async id => {
        if (id === 'revoked-1') throw new Error('Only a human-approved resume version can be exported.')
        return '# Verified Approved Text'
      },
    },
    getControl: () => ({ opportunities: [], intels: [], receipts: [], jobFeedback: [] }),
  })
  await assert.rejects(
    () => inspector3.handleAction({ type: 'prepare-export', resumeId: 'revoked-1' }),
    /human-approved/,
  )
  const okExport = await inspector3.handleAction({ type: 'prepare-export', resumeId: 'approved-1' })
  assert.equal(okExport.text, '# Verified Approved Text')

  // Desktop jobMatches ranking + filter counts (pinned / top / progress)
  const inspectorReal = createHostInspector({
    store: { summary: async () => ({ resumes: [] }) },
    getControl: () => ({
      opportunities: [
        { id: 'job-skip', company: 'SkipCo', title: 'QA', jd: '负责功能测试与用例执行。' },
        { id: 'job-good', company: 'GoodCo', title: 'Backend', jd: '负责 Go 微服务设计与调度优化。' },
        { id: 'job-top', company: 'TopCo', title: 'GPU Scheduler', jd: '负责万卡调度器核心开发。' },
        { id: 'job-pin', company: 'PinCo', title: 'Pinned Infra', url: 'https://jobs.bytedance.com/1', jd: '负责分布式训练基础设施。' },
      ],
      jobFeedback: { 'job-pin': { status: 'pinned', updatedAt: '2026-11-30T10:00:00Z' } },
      jobMatches: {
        'job-skip': { tier: 'skip', heuristicScore: 10 },
        'job-good': { tier: 'good', heuristicScore: 70, reason: '后端栈契合' },
        'job-top': { tier: 'top', heuristicScore: 95, reason: '调度核心背景高度吻合' },
      },
      receipts: [{ id: 'rec-1', opportunityId: 'job-good', type: 'opened', source: 'manual', occurredAt: '2026-11-30T09:00:00Z' }],
      intels: [],
    }),
  })
  const pinnedSnap = await inspectorReal.readView(new URL('http://local/inspector?view=snapshot&intent=jobs'), 'zh')
  assert.equal(pinnedSnap.jobs.activeFilter, 'pinned')
  assert.deepEqual(pinnedSnap.jobs.counts, { compare: 0, pinned: 1, top: 2, progress: 1 })
  assert.equal(pinnedSnap.jobs.items[0].id, 'job-pin')
  assert.equal(pinnedSnap.jobs.items[0].sourceSite, 'jobs.bytedance.com')

  const emptyPinnedExplicit = await inspectorReal.readView(new URL('http://local/inspector?view=snapshot&intent=jobs&filter=pinned'), 'zh')
  assert.equal(emptyPinnedExplicit.jobs.activeFilter, 'pinned')
  const inspectorNoPinned = createHostInspector({
    store: { summary: async () => ({ resumes: [] }) },
    getControl: () => ({
      opportunities: [{ id: 'job-top', company: 'TopCo', title: 'GPU', jd: '负责万卡集群调度。' }],
      jobMatches: { 'job-top': { tier: 'top', heuristicScore: 95 } },
      jobFeedback: {},
      receipts: [],
      intels: [],
    }),
  })
  const zeroPinnedSnap = await inspectorNoPinned.readView(new URL('http://local/inspector?view=snapshot&intent=jobs&filter=pinned'), 'zh')
  assert.equal(zeroPinnedSnap.jobs.counts.pinned, 0)
  assert.equal(zeroPinnedSnap.jobs.items.length, 0)

  const topSnap = await inspectorReal.readView(new URL('http://local/inspector?view=snapshot&intent=jobs&filter=top'), 'zh')
  assert.equal(topSnap.jobs.activeFilter, 'top')
  assert.deepEqual(topSnap.jobs.items.map(j => j.id), ['job-top', 'job-good'])
  assert.equal(topSnap.jobs.items[0].matchTierLabel, '高匹配')
  assert.equal(topSnap.jobs.items[0].matchReason, '调度核心背景高度吻合')

  const bridgeSrc = readFileSync(new URL('../client/dsh-native-bridge.jsx', import.meta.url), 'utf8')
  for (const tname of [
    'career_broker_list_focus_jobs',
    'career_broker_compare_jobs',
    'career_broker_note_job_fact',
    'career_broker_read_jd_span',
    'career_broker_inspect_resume',
    'career_broker_propose_resume_edits',
    'career_broker_propose_progress',
    'career_broker_import_opportunity',
    'career_broker_register_ats_board',
    'career_broker_record_work_win',
  ]) {
    assert.ok(bridgeSrc.includes(tname), `Missing workbench intent mapping for ${tname}`)
  }
  assert.doesNotMatch(bridgeSrc, /dsh:floating-chat-expand/)
  assert.match(bridgeSrc, /requestDraftInitialization/)
  assert.match(bridgeSrc, /navBySession/)
  assert.match(bridgeSrc, /if \(hasOpaqueRefs\) return false/)
  assert.match(bridgeSrc, /resetSelection:\s*true/)
  assert.match(bridgeSrc, /summarizeTurnArtifacts/)
  assert.match(bridgeSrc, /const inlineRefs = \(!hasAddRefs && freshRefs\.length > 0\)/)
  assert.match(bridgeSrc, /isForeground/)
  assert.match(bridgeSrc, /data-niuma-spotlight/)
  assert.match(bridgeSrc, /querySelectorAll/)
  assert.match(bridgeSrc, /mountedSessionId !== String\(sessionId\)/)
  assert.match(indexSrc, /launchNiumaSidebarRedirect/)
  assert.match(indexSrc, /if \(!beforeOpenRan\) return/)
  assert.match(indexSrc, /workbench\.openingRightSidebar/)
  assert.match(indexSrc, /holdSidebarGuideAutoSeen/)
  assert.match(indexSrc, /stateCtrl\.abort\(\)/)
  assert.match(wbSrc, /isSidebarGuideAutoSeenHeld/)
  assert.match(wbSrc, /detail\?\.profileKey/)
  assert.match(bridgeSrc, /workbench\.spotlightWelcome/)

  // New-user vs returning-user sidebar entry coachmark logic
  const { resolveSidebarEntryGuide } = await import('../client/shared.js')
  assert.deepEqual(resolveSidebarEntryGuide({ state: { resumes: [], opportunities: [], config: {} }, seenBefore: false }), {
    variant: 'welcome',
    isReturning: false,
  })
  assert.deepEqual(resolveSidebarEntryGuide({ state: null, seenBefore: false }), {
    variant: 'welcome',
    isReturning: false,
  })
  assert.deepEqual(resolveSidebarEntryGuide({ state: { resumes: [{ id: 'r1' }] }, seenBefore: false }), {
    variant: 'migrated',
    isReturning: true,
  })
  assert.deepEqual(resolveSidebarEntryGuide({ state: { config: { goal: 'Infra' } }, seenBefore: false }), {
    variant: 'migrated',
    isReturning: true,
  })
  assert.deepEqual(resolveSidebarEntryGuide({ state: { resumes: [{ id: 'r1' }] }, seenBefore: true }), {
    variant: 'none',
    isReturning: true,
  })
  assert.deepEqual(resolveSidebarEntryGuide({ state: null, seenBefore: true }), {
    variant: 'none',
    isReturning: false,
  })
  assert.match(wbSrc, /both:\s*'1'/)
  assert.match(wbSrc, /clear-compare/)
  assert.match(wbSrc, /niuma:cancel-resume-autosave/)
  assert.doesNotMatch(wbSrc, /ca-sb-cmp-quotes|askQuoteBtn|onQuoteJob/)
  const rwSrc = readFileSync(new URL('../client/ResumeWorkbench.jsx', import.meta.url), 'utf8')
  const erSrc = readFileSync(new URL('../client/EditorialReview.jsx', import.meta.url), 'utf8')
  assert.match(wbSrc, /resumeProposalBridge/)
  assert.match(wbSrc, /readJobsCompareState/)
  assert.match(wbSrc, /clearLocalUndo/)
  assert.match(rwSrc, /<NativeProposalReview/)
  assert.match(rwSrc, /resumeProposalBridge\?\.busy/)
  assert.match(erSrc, /EditorialReviewCard/)
  assert.match(erSrc, /data-surface=\{surface\}/)
  assert.match(erSrc, /surface="native-proposal-review"/)
  assert.match(erSrc, /<EditorialDiff/)
  assert.doesNotMatch(css, /\.ca-sb-bridge-diff-list|\.ca-sb-diff-del|\.ca-sb-diff-add/)
  assert.match(css, /\.ca-sb-native-actions/)

  // computeNativeProposalPreviewText strictly verifies lineIndex & baseText equality (zero wrong-project fallback)
  const { computeNativeProposalPreviewText } = await import('../src/resume-diff.mjs')
  const baseDoc = '# Candidate\n## Experience\n- Maintained automation\n- Supported pipelines'
  const proposalSample = {
    items: [{ id: 'e1', lineIndex: 2, originalLine: '- Maintained automation', proposedLine: '- Owned release automation' }],
  }
  assert.equal(
    computeNativeProposalPreviewText({
      matchesCurrent: true,
      hasUnappliedStaged: false,
      proposal: proposalSample,
      selectedEditIds: ['e1'],
      baseText: baseDoc,
      editorText: baseDoc,
    }),
    '# Candidate\n## Experience\n- Owned release automation\n- Supported pipelines',
  )
  // Detached editor text (partial tailored selection or unsaved edits) returns null instead of mismatching
  assert.equal(
    computeNativeProposalPreviewText({
      matchesCurrent: true,
      hasUnappliedStaged: false,
      proposal: proposalSample,
      selectedEditIds: ['e1'],
      baseText: baseDoc,
      editorText: '# Candidate\n## Projects\n- Maintained automation\n## Experience\n- Supported pipelines',
    }),
    null,
  )

  // 0.2.0 native-only sidebar invariants: active-resume sync & 0 embedded composers in sidebar
  const syncInspector = createHostInspector({
    store: {
      summary: async () => ({
        defaultMasterTrackId: 'res-master',
        resumes: [
          { id: 'res-master', title: '基础主简历', status: 'approved', updatedAt: '2026-11-30T10:00:00Z' },
          { id: 'res-bili', title: '哔哩哔哩 · 资深后端开发工程师', status: 'pending', updatedAt: '2026-11-30T11:00:00Z' },
        ],
      }),
      previewResume: async id => (id === 'res-bili' ? '# 哔哩哔哩定向版' : '# 基础主简历'),
    },
    getControl: () => ({ opportunities: [], intels: [], receipts: [], jobFeedback: {} }),
    resumeFor: (list, _oppId, trackId) => list.find(r => r.id === trackId || r.trackId === trackId) || list[0],
  })
  const defaultSnap = await syncInspector.readView(new URL('http://local/inspector?view=snapshot&intent=resume'), 'zh')
  assert.equal(defaultSnap.resume.id, 'res-master')
  await syncInspector.handleAction({ type: 'select-resume', resumeId: 'res-bili' })
  await syncInspector.handleAction({ type: 'sync-ui-context', tab: 'resume', jobId: '' })
  const syncedSnap = await syncInspector.readView(new URL('http://local/inspector?view=snapshot&intent=resume'), 'zh')
  assert.equal(syncedSnap.resume.id, 'res-bili')
  assert.equal(syncInspector.getUiContext().resumeId, 'res-bili')

  // Passive read for old resume ID must not overwrite selected active resume B
  const staleRead = await syncInspector.buildResumeSnapshot('res-master', 'zh')
  assert.equal(staleRead.resume.id, 'res-master')
  assert.equal(syncInspector.getUiContext().resumeId, 'res-bili')
  syncInspector.reset()
  assert.equal(syncInspector.getUiContext().resumeId, '')

  const resumeWbSrc = readFileSync(new URL('../client/ResumeWorkbench.jsx', import.meta.url), 'utf8')
  const libSrc = readFileSync(new URL('../client/ResumeLibrary.jsx', import.meta.url), 'utf8')
  const jobsSrc = readFileSync(new URL('../client/JobsView.jsx', import.meta.url), 'utf8')
  const detailSrc = readFileSync(new URL('../client/JobDetailSheet.jsx', import.meta.url), 'utf8')
  const jdSrc = readFileSync(new URL('../client/JobJdWorkbench.jsx', import.meta.url), 'utf8')
  const insightsSrc = readFileSync(new URL('../client/MarketInsights.jsx', import.meta.url), 'utf8')
  assert.match(resumeWbSrc, /\{editable && !inSidebar && <FloatingResumeCommandBar/)
  assert.match(resumeWbSrc, /inSidebar && typeof onStartSession === 'function'/)
  assert.doesNotMatch(libSrc, /<Composer\b/)
  assert.doesNotMatch(jobsSrc, /<Composer\b/)
  assert.doesNotMatch(detailSrc, /<Composer\b/)
  assert.doesNotMatch(jdSrc, /jd-study-chat/)
  assert.match(jdSrc, /handleTermEscalate|onStartSession/)
  assert.doesNotMatch(insightsSrc, /CapabilityRadarChart|MarketCompositionCard|PatrolActivityChart|ca-ins-table|actionPlanTitle|ca-ins-funnel|ca-ins-strategy-card/)
  assert.match(insightsSrc, /__dshAsyncRequire.*client\.market-charts\.js|client\.market-charts\.js/)
  assert.match(insightsSrc, /ca-ins-pulse-band/)
  assert.match(insightsSrc, /ca-ins-quadrant-card/)
  assert.match(insightsSrc, /ca-ins-charts-grid/)

  // Smooth left<->right linkage checks: non-modal inline SideSheet, broker tool meta & inspector bumps, debrief & multi-select compare
  const motionSrc = readFileSync(new URL('../client/Motion.jsx', import.meta.url), 'utf8')
  assert.match(motionSrc, /export const SidebarSurfaceContext = React\.createContext\(false\)/)
  assert.match(motionSrc, /triggerRef\.current\?\.closest\?\.\('\.ca-sheet-shell, \.ca-page'\)/)
  assert.match(motionSrc, /document\.addEventListener\('keydown',\s*onKeyDown,\s*true\)/)
  assert.match(motionSrc, /ca-inline-sheet-layer/)
  assert.match(motionSrc, /ca-source-sheet is-inline/)
  assert.match(motionSrc, /dialog\.current\?\.contains\(event\.target\)/)
  assert.match(motionSrc, /createPortal\(inlineEl,\s*portalHost\)/)
  assert.match(jdSrc, /if \(!inSidebar\) dismiss\?\.\(\)/)
  assert.match(css, /\.ca-inline-sheet-layer/)
  assert.match(css, /width:\s*min\(440px,\s*100%\)/)
  assert.match(css, /width:\s*min\(680px,\s*100%\)/)
  assert.match(css, /\.ca-sb-inline-chip-text/)
  assert.match(css, /\.ca-sb-turn-card-icon/)
  assert.match(css, /\.ca-sb-turn-card-label/)
  assert.match(css, /width:\s*fit-content/)
  assert.match(css, /\.ca-source-sheet\.is-inline/)
  const zhMsg = JSON.parse(readFileSync(new URL('../locale/messages/zh.json', import.meta.url), 'utf8'))
  for (const k of ['openRight', 'turnCardJobs', 'turnCardResume', 'turnCardResumeDraft', 'turnCardJobsSync', 'turnCardResumeSync']) {
    assert.doesNotMatch(zhMsg.workbench[k], /右侧/, `turn card key ${k} must avoid directional wording`)
  }
  const studioCss = readFileSync(new URL('../client/styles/02-resume-studio.css', import.meta.url), 'utf8')
  const drawersCss = readFileSync(new URL('../client/styles/03-drawers-jobs-base.css', import.meta.url), 'utf8')
  assert.match(studioCss, /\.ca-add-to-chat-btn/)
  assert.match(studioCss, /\.ca-studio-more-menu/)
  assert.match(studioCss, /\.ca-studio-icon-btn/)
  assert.match(drawersCss, /\.ca-adv-card\.is-open \.ca-adv-toggle/)
  assert.doesNotMatch(css, /\.ca-job-compare-btn|\.ca-studio-quick-bar|\.ca-sb-native-rail/)
  const sourcesSrc = readFileSync(new URL('../client/Sources.jsx', import.meta.url), 'utf8')
  const jdWbSrc = readFileSync(new URL('../client/JobJdWorkbench.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(resumeWbSrc, /OnboardingModelCard/)
  assert.match(resumeWbSrc, /data-onboarding-path="left-import"/)
  assert.match(resumeWbSrc, /data-onboarding-path="left-draft"/)
  assert.match(resumeWbSrc, /<DeepSeekMark size=\{13\} \/>/)
  assert.doesNotMatch(resumeWbSrc, /createBlankResume\(\{\s*withAgent:\s*true\s*\}\)/)
  assert.match(sourcesSrc, /focusSection === 'model'/)
  assert.match(sourcesSrc, /data-surface="analysis-model-setting"/)
  assert.match(jdWbSrc, /onSources\('model'\)/)
  assert.match(bridgeSrc, /lastSeededPromptBySession/)
  assert.match(bridgeSrc, /replaceSeeded/)
  assert.match(bridgeSrc, /pickFiles/)
  assert.match(zhMsg.insights.emptyGoJobs, /^←/)
  assert.doesNotMatch(JSON.stringify(zhMsg), /深度任务/)

  assert.match(bridgeSrc, /seededChatDrafts/)
  assert.match(bridgeSrc, /niuma:source-forgotten/)
  assert.match(bridgeSrc, /\.ca-in-sidebar \.ca-source-sheet/)
  assert.match(resumeWbSrc, /const activeSeed = localSeedPrompt \|\| seedPrompt/)
  assert.match(resumeWbSrc, /returnJob=\{returnJob\}/)
  assert.match(resumeWbSrc, /const sheetOverlays = <>/)
  assert.match(resumeWbSrc, /onStartSession\(\{\s*prompt:\s*seedText,\s*sourceIds,\s*resume:\s*item/)
  assert.match(jobsSrc, /navDrawer\?\.drawer === 'pending-imports'/)
  assert.match(jobsSrc, /triggerWorkbenchJobsSend\(\[job\],\s*\{\s*prompt:\s*''\s*\}\)/)
  assert.match(jobsSrc, /onAddToChat/)
  const cardSrc = readFileSync(new URL('../client/JobCard.jsx', import.meta.url), 'utf8')
  assert.match(cardSrc, /ca-add-to-chat-btn[\s\S]*name=.*chatPlus/)
  assert.match(jobsSrc, /<JobCard/)
  assert.match(jobsSrc, /ca-jobs-cockpit\$\{inSidebar \? ' is-single-col' : ''\}/)
  assert.match(jobsSrc, /compact=\{inSidebar\}/)
  assert.doesNotMatch(jobsSrc, /triggerCompareInMainChat|ca-sb-native-rail/)
  assert.match(bridgeSrc, /const hasPrompt = Boolean\(String\(prompt \|\| ''\)\.trim\(\)\)/)
  const pendingDrawerSrc = readFileSync(new URL('../client/PendingImportsDrawer.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(pendingDrawerSrc, /collectTabBoards|cuaModeHunt/)
  assert.match(pendingDrawerSrc, /ca-pending-act-commit[\s\S]*ca-pending-act-remove/)
  const insightsCssSrc = readFileSync(new URL('../client/styles/08-insights-sheets-latest.css', import.meta.url), 'utf8')
  assert.match(insightsCssSrc, /@container ca-page \(max-width: 560px\)[\s\S]*ca-pending-act-commit \{ order: 1; \}[\s\S]*ca-pending-act-remove \{ order: 2; \}[\s\S]*ca-pending-act-view \{ order: 3; \}[\s\S]*ca-pending-act-edit \{ order: 4; \}/)
  const sidebarCssSrc = readFileSync(new URL('../client/styles/09-sidebar-workbench.css', import.meta.url), 'utf8')
  assert.doesNotMatch(sidebarCssSrc, /max-width:\s*420px[\s\S]*grid-area:\s*2 \/ 1 \/ 3 \/ 3/)
  const deckSrc = readFileSync(new URL('../client/JobsSpotlightDeck.jsx', import.meta.url), 'utf8')
  assert.match(deckSrc, /<JobCard/)
  assert.match(resumeWbSrc, /ca-add-to-chat-btn/)
  assert.match(resumeWbSrc, /ca-studio-more-menu/)
  assert.doesNotMatch(resumeWbSrc, /ca-studio-quick-bar|ca-graph-trigger-btn/)
  assert.match(resumeWbSrc, /onQuoteSelection/)
  const paperSrc = readFileSync(new URL('../client/LocalTemplatePaper.jsx', import.meta.url), 'utf8')
  assert.match(paperSrc, /ca-paper-quote-pill/)
  assert.doesNotMatch(paperSrc, /CURATED_TEMPLATE_IDS/)
  assert.doesNotMatch(bridgeSrc, /commandUi/)
  assert.doesNotMatch(bridgeSrc, /SidebarJobPicker/)

  // Multi-platform file parser removed; toolbar import guides via left-chat pickFiles; composer references deduplicate via occurrences + draft
  const hostSrc = readFileSync(new URL('../src/host.mjs', import.meta.url), 'utf8')
  const librarySrc = readFileSync(new URL('../client/ResumeLibrary.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(hostSrc, /parse-resume-file/)
  assert.doesNotMatch(librarySrc, /parse-resume-file|ca-file-dropzone/)
  assert.match(librarySrc, /ca-library-tabs-row[\s\S]*ca-add-to-chat-btn[\s\S]*name="chatPlus"/)
  assert.match(resumeWbSrc, /onOpenImport=\{\(\)\s*=>\s*\{[\s\S]*seedLeftChat\(t\('resume\.leftImportStarterPrompt'\),\s*\{\s*openFilePicker:\s*true\s*\}\)/)
  assert.match(bridgeSrc, /snap\?\.occurrences/)
  assert.match(bridgeSrc, /existingDraftStr\.includes\(r\.ref\)/)
  assert.match(bridgeSrc, /existingDraftStr\.includes\(cleanQuote\)/)

  // Manual edit rollback fixes & LocalRichEditor selection quote pill
  const richSrc = readFileSync(new URL('../client/LocalRichEditor.jsx', import.meta.url), 'utf8')
  assert.match(indexSrc, /onConsumeFocusedResume=\{consumeFocusedResume\}/)
  assert.match(resumeWbSrc, /appliedInitialIdRef/)
  assert.match(resumeWbSrc, /inFlightAutoSaveRef/)
  assert.match(resumeWbSrc, /handleQuoteSelection/)
  assert.match(richSrc, /onQuoteSelection\s*=\s*null/)
  assert.match(richSrc, /ca-paper-quote-pill/)

  // registerBrokerDshTools emits presentationMeta and bumps inspector while preserving text contracts
  const { registerBrokerDshTools } = await import('../src/dsh-tools.mjs')
  const registered = new Map()
  const bumpCalls = []
  const cadenceChanges = []
  const ingestedEvents = []
  const disposeBroker = registerBrokerDshTools({
    ctx: {},
    optionalService: name => (name === 'tools' ? { register: def => { registered.set(def.name, def); return () => registered.delete(def.name) } } : null),
    exclusive: fn => fn(),
    stageOpportunities: async items => ({ count: items.length, staged: items }),
    registerAtsBoard: async () => ({ stagedCount: 2, nextAction: 'stop', message: '已成功切换为 feishu 原生高速直连，已将 2 个岗位写入「待确认」抽屉。' }),
    setPatrolCadence: async intervalMinutes => {
      cadenceChanges.push(intervalMinutes)
      return { intervalMinutes, message: `已将官网定时巡检频次调整为每 ${intervalMinutes} 分钟一次（${intervalMinutes} 分钟），未改动授权或送模开关。` }
    },
    store: {
      ingestEvents: async evs => {
        ingestedEvents.push(...evs)
        return { accepted: true, evidence: evs }
      },
      importResume: async ({ title, text }) => ({ id: 'res-draft-1', title, text, status: 'pending' }),
    },
    ensureManualAuthorized: async () => {},
    publish: () => {},
    inspector: { bump: intent => bumpCalls.push(intent) },
  })
  try {
    const impTool = registered.get('career_broker_import_opportunity')
    const impReply = await impTool.execute({ jobs: [{ company: 'MiniMax', title: 'Infra' }, { company: 'ByteDance', title: 'Go' }] })
    assert.match(impReply, /^已暂存 2 个岗位/)
    assert.deepEqual(impTool.output.presentationMeta({ jobs: [{}, {}] }, impReply), {
      niumaWorkbench: true, intent: 'jobs', action: 'staged-jobs', count: 2,
    })

    const atsTool = registered.get('career_broker_register_ats_board')
    const atsReply = await atsTool.execute({ url: 'https://demo.jobs.feishu.cn/demo' })
    assert.match(atsReply, /\[nextAction=stop\]$/)
    assert.deepEqual(atsTool.output.presentationMeta({}, atsReply), {
      niumaWorkbench: true, intent: 'jobs', action: 'staged-jobs', count: 2,
    })

    const winTool = registered.get('career_broker_record_work_win')
    const winReply = await winTool.execute({ title: 'KV 缓存优化', text: '将首字延迟降低 30%', sourceRef: 'PR #418 · infer-gateway' })
    assert.match(winReply, /已将工作成果「KV 缓存优化」放入牛马经纪人待审区/)
    assert.equal(ingestedEvents.at(-1)?.sourceRef, 'PR #418 · infer-gateway')
    const winBlankRefReply = await winTool.execute({ title: '调优流水线', text: '降低编译耗时 20%' })
    assert.match(winBlankRefReply, /已将工作成果「调优流水线」放入牛马经纪人待审区/)
    assert.equal(Object.hasOwn(ingestedEvents.at(-1), 'sourceRef'), false, 'blank sourceRef must not be fabricated')
    assert.deepEqual(winTool.output.presentationMeta({ title: 'KV 缓存优化' }, winReply), {
      niumaWorkbench: true, intent: 'resume', action: 'work-win', title: 'KV 缓存优化', count: 1,
    })

    const draftTool = registered.get('career_broker_save_resume_draft')
    const draftReply = await draftTool.execute({ title: '基础简历', markdown: '# 林予安\n\n## 工作经历\n- 构建推理平台与千卡调度系统' })
    const draftMeta = draftTool.output.presentationMeta({ title: '基础简历' }, draftReply)
    assert.deepEqual(draftMeta, {
      niumaWorkbench: true, intent: 'resume', action: 'resume-draft', resumeId: 'res-draft-1', title: '基础简历', count: 1,
    })

    const cadenceTool = registered.get('career_broker_set_patrol_cadence')
    assert.ok(cadenceTool, 'career_broker_set_patrol_cadence should be registered')
    const cadenceReply = await cadenceTool.execute({ intervalMinutes: 300 })
    assert.match(cadenceReply, /300/)
    const cadenceDailyReply = await cadenceTool.execute({ intervalMinutes: 1440 })
    assert.match(cadenceDailyReply, /1440/)
    assert.deepEqual(cadenceChanges, [300, 1440])
    assert.deepEqual(cadenceTool.output.presentationMeta({ intervalMinutes: 1440 }, cadenceDailyReply), {
      niumaWorkbench: true, intent: 'jobs', action: 'patrol-cadence', intervalMinutes: 1440, ok: true,
    })
    await assert.rejects(() => cadenceTool.execute({ intervalMinutes: 1 }), /60 至 10080/)
    await assert.rejects(() => cadenceTool.execute({ intervalMinutes: 59 }), /60 至 10080/)
    await assert.rejects(() => cadenceTool.execute({ intervalMinutes: 10081 }), /60 至 10080/)

    assert.deepEqual(bumpCalls, ['jobs', 'jobs', 'resume', 'resume', 'resume'])
  } finally {
    disposeBroker()
  }
})

test('resolveBasisResume pairs primaryResume ID with its own track title even when a pending draft track is default', async t => {
  const { callGet, callPost } = await mountHostFixture(t, { sendToModel: false })

  const impA = await callPost('action', {
    action: 'resume-import',
    title: '主简历 A',
    text: '# 张三\n\n## 工作经历\n- 构建企业级风控与实时报表系统。\n',
  })
  assert.equal(impA.status, 200)
  const stA = await callGet('state')
  const resumeAId = stA.data.resumes[0].id
  const revA = await callPost('action', { action: 'resume-review', id: resumeAId, decision: 'approve' })
  assert.equal(revA.status, 200)

  // Save a second master resume B as pending draft and promote track B to default
  const impB = await callPost('action', {
    action: 'resume-import',
    title: '待审草稿 B',
    text: '# 张三\n\n## 工作经历\n- 新增草稿版本尚未批准。\n',
  })
  assert.equal(impB.status, 200)
  const stateBefore = await callGet('state')
  const tree = organizeResumeVersions(stateBefore.data.resumes)
  const trackB = tree.masters.find(m => m.title === '待审草稿 B')
  assert.ok(trackB?.trackId, 'pending master track B exists')
  assert.equal(trackB.latestApproved, null, 'track B has no approved version yet')

  const setDef = await callPost('action', { action: 'resume-set-default', trackId: trackB.trackId })
  assert.equal(setDef.status, 200)

  const afterState = await callGet('state')
  const basis = afterState.data.marketRadar?.basisResume
  assert.equal(basis?.id, resumeAId, 'basisResume.id must stay bound to approved resume A')
  assert.equal(basis?.title, '主简历 A', 'basisResume.title must match resume A track, never pending track B')
})

test('career_broker_read_market_insights enforces shareable-only isolation, gate epoch abort, and presentationMeta', async t => {
  const { registeredTools, callGet, callPost } = await mountHostFixture(t, { sendToModel: true })

  // Seed goal, approved resume, target & off-target jobs
  await callPost('action', {
    action: 'configure',
    config: { goal: 'AI Infra 上海', searchTerms: ['Kubernetes', 'Go'], careerLevel: 'senior' },
  })
  await callPost('action', {
    action: 'resume-import',
    title: '主简历',
    text: '# 林予安\n\n## 工作经历\n- 负责 Kubernetes 集群管理与推理网关。\n',
  })
  const stRes = await callGet('state')
  const resumeId = stRes.data.resumes[0].id
  await callPost('action', { action: 'resume-review', id: resumeId, decision: 'approve' })

  await callPost('action', {
    action: 'job-add',
    jobs: [
      {
        company: 'AcmeAI',
        title: 'AI Infra Engineer',
        location: '上海',
        url: 'https://acme.example/infra',
        jd: '负责 Kubernetes 集群调度、Go 微服务开发与 CUDA 推理加速优化，要求 5 年经验。',
      },
      {
        company: 'BetaCloud',
        title: 'Senior Go Engineer',
        location: '北京',
        url: 'https://beta.example/go',
        jd: '负责 Go 分布式存储系统与 Kubernetes 调度平台开发。',
      },
    ],
  })

  // Seed 2 evidence items: 1 pending/private (MUST NEVER leak), 1 approved+shareable (SHOULD appear)
  const privIngest = await callPost('action', {
    action: 'ingest',
    event: {
      id: 'ev-priv-ins',
      sourceId: 'manual',
      projectId: 'personal',
      kind: 'manual',
      occurredAt: '2026-12-01T08:00:00.000Z',
      evidence: [{ title: 'PRIVATE_INSIGHTS_LEAK_TITLE', text: '使用 CUDA 进行内部保密压测 PRIVATE_INSIGHTS_LEAK_BODY' }],
    },
  })
  assert.equal(privIngest.status, 200)
  const shareIngest = await callPost('action', {
    action: 'ingest',
    event: {
      id: 'ev-share-ins',
      sourceId: 'manual',
      projectId: 'personal',
      kind: 'manual',
      occurredAt: '2026-12-01T09:00:00.000Z',
      evidence: [{ title: 'SHAREABLE_GO_GATEWAY_WIN', text: '主导 Go 高并发推理网关性能优化' }],
    },
  })
  assert.equal(shareIngest.status, 200)
  const shareEvId = shareIngest.data.result?.evidence?.[0]?.id
  assert.ok(shareEvId)
  const revEv = await callPost('action', {
    action: 'review',
    id: shareEvId,
    decision: 'approve',
    shareable: true,
  })
  assert.equal(revEv.status, 200)

  const insightsTool = registeredTools.get('career_broker_read_market_insights')
  assert.ok(insightsTool, 'career_broker_read_market_insights must be registered')
  assert.deepEqual(insightsTool.output.presentationMeta({}, '{}'), {
    niumaWorkbench: true,
    intent: 'insights',
    action: 'read-insights',
  })

  const overviewJson = await insightsTool.execute({ scope: 'target', focus: 'overview' })
  assert.doesNotMatch(overviewJson, /PRIVATE_INSIGHTS_LEAK_TITLE/)
  assert.doesNotMatch(overviewJson, /PRIVATE_INSIGHTS_LEAK_BODY/)
  assert.match(overviewJson, /SHAREABLE_GO_GATEWAY_WIN/)
  const overview = JSON.parse(overviewJson)
  assert.equal(overview.scope, 'target')
  assert.equal(overview.focus, 'overview')
  assert.equal(overview.goalContext.basisResume?.id, resumeId)
  assert.ok(overview.marketPulse.activeCount >= 1)

  const skillJson = await insightsTool.execute({ scope: 'target', focus: 'skill', topic: 'Go' })
  const skillParsed = JSON.parse(skillJson)
  assert.equal(skillParsed.focus, 'skill')
  assert.ok(Array.isArray(skillParsed.skillFocus) && skillParsed.skillFocus.some(s => /go/i.test(s.label)))

  const gapsJson = await insightsTool.execute({ scope: 'target', focus: 'gaps' })
  assert.doesNotMatch(gapsJson, /PRIVATE_INSIGHTS_LEAK/)
  const gapsParsed = JSON.parse(gapsJson)
  assert.ok(gapsParsed.resumeGapSummary)

  const recalJson = await insightsTool.execute({ scope: 'all', focus: 'recalibrate' })
  const recalParsed = JSON.parse(recalJson)
  assert.equal(recalParsed.scope, 'all')
  assert.equal(recalParsed.focus, 'recalibrate')
  assert.ok(recalParsed.recalibration?.target)
  assert.ok(recalParsed.recalibration?.all)
  assert.ok(recalParsed.recalibration.all.activeCount >= recalParsed.recalibration.target.activeCount)

  // Narrowing source projects removes prior project's shareable evidence and linked reflections from insights tool
  await callPost('action', {
    action: 'configure',
    config: { mode: 'observe', sources: [{ id: 'github', projects: ['proj-a', 'proj-b'] }, { id: 'manual', projects: ['personal'] }] },
  })
  const projAIng = await callPost('action', {
    action: 'ingest',
    event: {
      id: 'ev-proj-a',
      sourceId: 'github',
      projectId: 'proj-a',
      kind: 'commit',
      occurredAt: '2026-12-01T10:00:00.000Z',
      evidence: [{ title: 'PROJ_A_REMOVED_GRANT_TITLE', text: 'Built CUDA profiler in proj-a' }],
    },
  })
  const projAEvId = projAIng.data.result?.evidence?.[0]?.id
  assert.ok(projAEvId)
  await callPost('action', { action: 'review', id: projAEvId, decision: 'approve', shareable: true })
  const projARefl = await callPost('action', {
    action: 'reflect',
    reflection: {
      sourceId: 'github',
      projectId: 'proj-a',
      dimension: 'strength',
      title: 'PROJ_A_REFL_TITLE',
      text: 'PROJ_A_REFL_BODY',
      evidenceIds: [projAEvId],
    },
  })
  const projAReflId = projARefl.data.result?.id
  if (projAReflId) {
    await callPost('action', { action: 'review', id: projAReflId, kind: 'reflection', decision: 'approve' })
  }
  await callPost('action', {
    action: 'configure',
    config: { sources: [{ id: 'github', projects: ['proj-b'] }, { id: 'manual', projects: ['personal'] }] },
  })
  const afterNarrowJson = await insightsTool.execute({ scope: 'target', focus: 'overview' })
  assert.doesNotMatch(afterNarrowJson, /PROJ_A_REMOVED_GRANT_TITLE/, 'Evidence from removed project must not leak into insights tool')
  const afterNarrowGapsJson = await insightsTool.execute({ scope: 'target', focus: 'gaps' })
  assert.doesNotMatch(afterNarrowGapsJson, /PROJ_A_REMOVED_GRANT_TITLE/, 'Evidence from removed project must not leak into gaps focus')
  assert.doesNotMatch(afterNarrowGapsJson, /PROJ_A_REFL_TITLE|PROJ_A_REFL_BODY/, 'Reflections from removed project must not leak into gaps focus')

  // Unit-level defense-in-depth: formatInsightsToolPayload downgrades non-shareable in_work_only skills
  const { formatInsightsToolPayload } = await import('../src/dsh-workbench-tools.mjs')
  const sanitized = formatInsightsToolPayload({
    targetAnalysis: {
      activeCount: 2,
      jdCount: 2,
      topSkills: [
        {
          id: 'cuda',
          label: 'CUDA',
          count: 2,
          pct: 100,
          coverage: 'in_work_only',
          matchedEvidence: [{ id: 'ev-priv', title: 'SECRET_NON_SHAREABLE', status: 'pending', shareable: false }],
        },
      ],
      v3: {
        skillBars: {
          items: [{ id: 'cuda', label: 'CUDA', count: 2, pct: 100, coverage: 'in_work_only', evidenceTitle: 'SECRET_NON_SHAREABLE' }],
        },
        nextAction: { kind: 'work_gem', evidenceTitle: 'SECRET_NON_SHAREABLE' },
      },
    },
    evidence: [{ id: 'ev-priv', title: 'SECRET_NON_SHAREABLE', status: 'approved', shareable: false }],
  }, { scope: 'target', focus: 'gaps' })
  assert.doesNotMatch(JSON.stringify(sanitized), /SECRET_NON_SHAREABLE/)
  assert.equal(sanitized.resumeGapSummary.inWorkOnlySkills.length, 0)
  assert.equal(sanitized.resumeGapSummary.gapSkills[0]?.id, 'cuda')

  // Mid-flight gateEpoch flip aborts cleanly
  let epoch = 1
  const localTools = new Map()
  const disposeGate = registerWorkbenchDshTools({
    ctx: {},
    optionalService: n => (n === 'tools' ? { register: d => { localTools.set(d.name, d); return () => {} } } : null),
    getControl: () => ({ config: { sendToModel: true } }),
    isSendToModelAllowed: () => true,
    getGateEpoch: () => epoch,
    store: { summary: async () => ({}) },
    inspector: {},
    readMarketInsights: async () => {
      epoch += 1
      return { targetAnalysis: { activeCount: 1, jdCount: 1 } }
    },
  })
  await assert.rejects(
    () => localTools.get('career_broker_read_market_insights').execute({}),
    /变更|changed/,
  )
  disposeGate()
})

test('listedSalary persists cleanly through job-add, batch job-add, upsert preservation, and staged-jobs flow', async t => {
  const { callGet, callPost } = await mountHostFixture(t, { sendToModel: false })

  // 1) Single job-add sanitizes control characters and whitespace in listedSalary
  const singleRes = await callPost('action', {
    action: 'job-add',
    job: {
      company: 'AcmeSalary',
      title: 'Platform Lead',
      location: '上海',
      url: 'https://acme.example/sal-1',
      jd: '负责平台架构与调度优化。',
      listedSalary: '  45-65K\n\t×15薪\u0007  ',
    },
  })
  assert.equal(singleRes.status, 200)
  assert.equal(singleRes.data.result.listedSalary, '45-65K ×15薪')

  // 2) Upsert without listedSalary preserves existing non-empty listedSalary
  const upsertRes = await callPost('action', {
    action: 'job-add',
    job: {
      company: 'AcmeSalary',
      title: 'Platform Lead',
      location: '上海',
      url: 'https://acme.example/sal-1',
      jd: '负责平台架构与调度优化（补充说明）。',
    },
  })
  assert.equal(upsertRes.status, 200)
  assert.equal(upsertRes.data.result.listedSalary, '45-65K ×15薪')

  // 3) Batch job-add accepts salary alias and normalizes into listedSalary
  const batchRes = await callPost('action', {
    action: 'job-add',
    jobs: [
      {
        company: 'BatchCo',
        title: 'Backend Engineer',
        location: '北京',
        url: 'https://batch.example/sal-2',
        jd: 'Go 后端开发。',
        salary: '30-50K·16薪',
      },
    ],
  })
  assert.equal(batchRes.status, 200)
  assert.equal(batchRes.data.result.opportunities[0].listedSalary, '30-50K·16薪')

  // 4) Staged jobs flow preserves & updates listedSalary through commit
  const stageRes = await callPost('action', {
    action: 'staged-jobs-add',
    jobs: [{
      company: 'StageCo',
      title: 'ML Infra',
      location: '深圳',
      url: 'https://stage.example/sal-3',
      jd: 'GPU 推理框架研发。',
      listedSalary: '50-80K',
    }],
  })
  assert.equal(stageRes.status, 200)
  const stagedId = stageRes.data.result.staged[0].id
  assert.equal(stageRes.data.result.staged[0].listedSalary, '50-80K')

  const stPending = await callGet('state')
  const pendingRow = stPending.data.pendingOpportunities.find(p => p.id === stagedId)
  assert.equal(pendingRow?.listedSalary, '50-80K')

  const updRes = await callPost('action', {
    action: 'staged-job-update',
    id: stagedId,
    changes: { listedSalary: '55-85K×15薪' },
  })
  assert.equal(updRes.status, 200)
  assert.equal(updRes.data.result.listedSalary, '55-85K×15薪')

  // 5) Re-staging same URL with empty listedSalary preserves existing staged listedSalary
  const restageRes = await callPost('action', {
    action: 'staged-jobs-add',
    jobs: [{
      company: 'StageCo',
      title: 'ML Infra',
      location: '深圳',
      url: 'https://stage.example/sal-3',
      jd: 'GPU 推理框架研发（补充）。',
      listedSalary: '',
    }],
  })
  assert.equal(restageRes.status, 200)
  assert.equal(restageRes.data.result.staged[0].listedSalary, '55-85K×15薪', 'Re-staging same URL without salary must preserve captured listedSalary')

  const commitRes = await callPost('action', { action: 'staged-jobs-commit', ids: [restageRes.data.result.staged[0].id] })
  assert.equal(commitRes.status, 200)
  assert.equal(commitRes.data.result.opportunities[0].listedSalary, '55-85K×15薪')

  const finalState = await callGet('state')
  const byCompany = new Map(finalState.data.opportunities.map(o => [o.company, o]))
  assert.equal(byCompany.get('AcmeSalary')?.listedSalary, '45-65K ×15薪')
  assert.equal(byCompany.get('BatchCo')?.listedSalary, '30-50K·16薪')
  assert.equal(byCompany.get('StageCo')?.listedSalary, '55-85K×15薪')

  // 6) mergeBoards ATS patrol omitting listedSalary preserves captured listedSalary
  const { mergeBoards } = await import('../src/host-watch.mjs')
  const nextControl = {
    config: { searchTerms: [] },
    opportunities: [{
      id: 'feishu:acme:101',
      sourceId: 'feishu:acme',
      company: 'Acme',
      title: 'AI Infra',
      jd: 'K8s',
      listedSalary: '40-60K×16薪',
      firstSeenAt: '2026-12-01T00:00:00Z',
    }],
    jobMatches: {},
  }
  mergeBoards(nextControl, {
    results: [{ sourceId: 'feishu:acme', status: 'ok', complete: true }],
    opportunities: [{
      id: 'feishu:acme:101',
      sourceId: 'feishu:acme',
      company: 'Acme',
      title: 'AI Infra',
      jd: 'K8s & Go',
      firstSeenAt: '2026-12-04T00:00:00Z',
    }],
  })
  assert.equal(nextControl.opportunities[0].listedSalary, '40-60K×16薪', 'mergeBoards must preserve captured listedSalary when patrol omits it')
})

test('client bridge & index: TurnArtifacts skips insights hijack, structured { prompt, text, resume, jobs, sourceIds } scrubs on forget', async t => {
  const { build } = await import('esbuild')
  const { fileURLToPath, pathToFileURL } = await import('node:url')
  const outDir = await mkdtemp(join(tmpdir(), 'niuma-bridge-insights-'))
  t.after(() => rm(outDir, { recursive: true, force: true }))
  const outFile = join(outDir, 'index.mjs')
  await build({
    entryPoints: [fileURLToPath(new URL('../client/index.jsx', import.meta.url))],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    outfile: outFile,
    loader: { '.svg': 'dataurl' },
    define: { __CAREER_AGENT_CSS__: JSON.stringify('.ca-sb-turn-cards{}') },
    plugins: [{
      name: 'mock-dsh-ui',
      setup(b) {
        b.onResolve({ filter: /^(react|react\/jsx-runtime|react-dom|@deepseek-ai\/dsh-client-ui-primitives)$/ }, args => ({
          path: args.path,
          namespace: 'mock-lib',
        }))
        b.onResolve({ filter: /vendor\/reactive-resume-editor\/editor\.bundle\.js$/ }, args => ({
          path: args.path,
          namespace: 'mock-editor',
        }))
        b.onLoad({ filter: /.*/, namespace: 'mock-editor' }, () => ({
          contents: 'export const createResumeEditor = () => ({ destroy() {} }); export const directionStyles = ""; export const requiresMarkdownSource = () => false;',
          loader: 'js',
        }))
        b.onLoad({ filter: /.*/, namespace: 'mock-lib' }, args => {
          if (args.path === 'react') {
            return {
              contents: `
                export const createElement = (type, props, ...children) => ({ type, props: props || {}, children })
                export const Fragment = Symbol('Fragment')
                export const useState = init => [typeof init === 'function' ? init() : init, () => {}]
                export const useEffect = fn => { globalThis.__insBridgeEffects?.push(fn) }
                export const useLayoutEffect = () => {}
                export const useMemo = fn => fn()
                export const useRef = v => ({ current: v })
                export const useCallback = fn => fn
                export const useId = () => 'id1'
                export const useImperativeHandle = () => {}
                export const createContext = v => ({ Provider: ({ children }) => children, _default: v })
                export const useContext = c => c?._default
                export default { createElement, Fragment, useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useId, useImperativeHandle, createContext, useContext }
              `,
              loader: 'js',
            }
          }
          if (args.path === 'react/jsx-runtime') {
            return {
              contents: `
                export const Fragment = Symbol('Fragment')
                export const jsx = (type, props) => ({ type, props: props || {} })
                export const jsxs = jsx
                export const jsxDEV = jsx
              `,
              loader: 'js',
            }
          }
          if (args.path === 'react-dom') {
            return { contents: 'export const createPortal = (node) => node', loader: 'js' }
          }
          return {
            contents: 'export const Button = () => null; export const Switch = () => null; export const Checkbox = () => null; export const UserMessageBubble = () => null; export const writeClipboard = async () => {}; export const SegmentedControl = () => null; export const FishLogo = () => null; export const Tag = () => null; export const useDismissOnOutsidePointer = () => {}; export const useModalLayer = () => {}; export const DshModal = () => null; export const DshBadge = () => null; export const TextShimmer = () => null; export const StateDot = () => null; export const ShortcutKeys = () => null; export const FenceCodeBlock = () => null; export const MarkdownDelegateProvider = () => null; export const MarkdownText = () => null; export const useClipboardCopy = () => ({ copied: false, copy() {} }); export const DisclosureRow = () => null; export default {}',
            loader: 'js',
          }
        })
      },
    }],
  })

  const listeners = new Map()
  const prevWin = globalThis.window
  const prevDoc = globalThis.document
  globalThis.window = {
    addEventListener(type, fn) {
      const list = listeners.get(type) || []
      list.push(fn)
      listeners.set(type, list)
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || []
      listeners.set(type, list.filter(f => f !== fn))
    },
    dispatchEvent(evt) {
      for (const fn of listeners.get(evt?.type) || []) fn(evt)
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  }
  globalThis.document = {
    head: { querySelector: () => null, appendChild() {} },
    createElement: () => ({ setAttribute() {}, remove() {}, textContent: '' }),
  }
  t.after(() => {
    if (prevWin === undefined) delete globalThis.window
    else globalThis.window = prevWin
    if (prevDoc === undefined) delete globalThis.document
    else globalThis.document = prevDoc
  })

  const { apply } = await import(pathToFileURL(outFile).href)

  const registeredSlots = new Map()
  const registeredEvents = []
  const openedTabs = []
  const insertedRefs = []
  const startedSessions = []
  let draftText = ''
  let mountedSession = 'sess-insights'
  let turnItems = [{ callId: 'call-ins-1', intent: 'insights', action: 'read-insights', count: 0, hasWorkbenchMeta: true }]

  const fakeServices = {
    sidebarRight: {
      mounted: { getSnapshot: () => mountedSession },
      openTab(kind, opts) { openedTabs.push({ kind, opts }) },
    },
    layout: { selectPanel() {} },
    uiWorkspace: {
      startSession(_wsId, opts) {
        startedSessions.push(opts)
        draftText = opts?.prompt || ''
      },
    },
    sessions: {
      binding: sid => ({ ctx: { sid } }),
      list: () => [{ id: 'sess-insights' }],
    },
    conversation: {
      input: {
        requestDraftInitialization: (_binding, opts) => {
          draftText = opts?.prompt || ''
          return 'initialized'
        },
        for: () => ({
          state: { getSnapshot: () => ({ draft: draftText, occurrences: [] }) },
          setDraft: val => { draftText = val },
          canInsertReferences: () => true,
          addReferences: refs => { insertedRefs.push(...refs); return true },
          focus() {},
        }),
      },
    },
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (_slot, factory) => factory(),
      register: (meta, comp) => { registeredSlots.set(`${meta.name}:${meta.key || meta.id}`, { meta, comp }); return () => {} },
    },
    inputTriggers: { registerSource: () => () => {} },
    uiConversation: {
      userText: { register: () => () => {} },
      events: { register: def => { registeredEvents.push(def); return () => {} } },
      binding: () => ({
        target: () => ({
          getSnapshot: () => ({
            nodes: {
              turnDataSource: () => ({
                getSnapshot: () => turnItems,
                subscribe: () => () => {},
              }),
            },
          }),
        }),
      }),
    },
  }
  const fullCtx = {
    get: k => fakeServices[k] ?? null,
    inject(_deps, fn) { return fn(fakeServices) },
    slots: fakeServices.slots,
  }

  const cleanup = apply(fullCtx)
  t.after(() => { try { cleanup?.() } catch {} })

  // 1) TurnArtifacts MUST NOT hijack Right Sidebar away from insights for read-insights tool
  const evDef = registeredEvents[0]
  assert.deepEqual(
    evDef.match({ type: 'tool/result', data: { name: 'career_broker_read_market_insights', message: { source: { callId: 'call-ins-2' }, isError: false } } }),
    { id: 'call-ins-2', role: 'start' },
  )
  const insStarted = evDef.start({ id: 'call-ins-2' }, {
    event: {
      data: {
        name: 'career_broker_read_market_insights',
        meta: { niumaWorkbench: true, intent: 'insights', action: 'read-insights' },
      },
    },
  })
  assert.equal(insStarted.intent, 'insights')
  assert.equal(insStarted.action, 'read-insights')

  const tailReg = registeredSlots.get('conversation.chat.turnTail:dsh-niuma-broker/workbench-tail')
  globalThis.__insBridgeEffects = []
  tailReg.comp({ turn: { turn: 1 }, sessionId: 'sess-insights' })
  for (const fx of globalThis.__insBridgeEffects.splice(0)) fx()
  assert.equal(openedTabs.length, 0, 'career_broker_read_market_insights must NOT auto-switch Right Sidebar away from insights')

  // 2) handleSendPrompt forwards structured { text, resume, jobs, sourceIds } and scrubs on niuma:source-forgotten
  const paneReg = registeredSlots.get('sidebar.right.pane.tab:dsh-niuma-broker/workbench')
  const paneTree = paneReg.comp({ sessionId: 'sess-insights' })
  const wbNode = (Array.isArray(paneTree.children) ? paneTree.children : [paneTree.children]).find(c => typeof c?.type === 'function')
  assert.equal(typeof wbNode?.props?.onSendPrompt, 'function')

  const sent = wbNode.props.onSendPrompt({
    text: '结合本周项目一起设计一个 1-2 周的补齐实验',
    resume: { id: 'res-1', title: '主简历' },
    jobs: [
      { id: 'j-1', company: 'Acme', title: 'AI Infra' },
      { id: 'j-2', company: 'Beta', title: 'ML Sys' },
    ],
    sourceIds: ['board:acme', 'res-1'],
  })
  assert.equal(sent, true)
  assert.equal(draftText, '结合本周项目一起设计一个 1-2 周的补齐实验')
  assert.equal(insertedRefs.length, 3)
  assert.match(insertedRefs[0].ref, /niuma-resume:res-1/)
  assert.match(insertedRefs[1].ref, /niuma-job:j-1/)
  assert.match(insertedRefs[2].ref, /niuma-job:j-2/)

  // Dispatching niuma:source-forgotten scrubs the un-sent seeded draft immediately
  globalThis.window.dispatchEvent({ type: 'niuma:source-forgotten', detail: { sourceId: 'board:acme' } })
  assert.equal(draftText, '', 'niuma:source-forgotten must scrub seeded draft registered via sourceIds')

  // 3) Fallback path when no active sidebar session is mounted (uses uiWorkspace.startSession + tracks sourceIds)
  mountedSession = ''
  const fallbackPane = paneReg.comp({ sessionId: '' })
  const fallbackWb = (Array.isArray(fallbackPane.children) ? fallbackPane.children : [fallbackPane.children]).find(c => typeof c?.type === 'function')
  const sentFallback = fallbackWb.props.onSendPrompt({
    prompt: '评估是否扩充杭州目标城市',
    jobs: [{ id: 'j-3', company: 'Gamma', title: 'Infra' }],
    sourceIds: ['board:gamma'],
  })
  assert.equal(sentFallback, true)
  assert.equal(startedSessions.length, 1)
  assert.match(draftText, /评估是否扩充杭州目标城市/)
  globalThis.window.dispatchEvent({ type: 'niuma:source-forgotten', detail: { sourceId: 'board:gamma' } })
  assert.equal(draftText, '', 'niuma:source-forgotten must also scrub drafts seeded via uiWorkspace.startSession fallback')

  // 4) client/index.jsx startDshSession forwards plain string AND structured payload to bridge.sendPrompt
  const mainOnlySlots = new Map()
  const mainStarted = []
  let mainDraft = ''
  const mainCleanup = apply({
    get: k => (k === 'uiWorkspace'
      ? { startSession: (_id, opts) => { mainStarted.push(opts); mainDraft = opts?.prompt || '' } }
      : k === 'sessions'
        ? { list: () => [{ id: 'sess-main' }], binding: () => ({ ctx: { sid: 'sess-main' } }) }
        : k === 'conversation'
          ? { input: { for: () => ({ state: { getSnapshot: () => ({ draft: mainDraft }) }, setDraft: v => { mainDraft = v } }) } }
          : null),
    slots: {
      inject: (_s, f) => f(),
      register: (meta, comp) => { mainOnlySlots.set(`${meta.name}:${meta.key || meta.id}`, { meta, comp }); return () => {} },
    },
  })
  t.after(() => { try { mainCleanup?.() } catch {} })
  const mainSlot = mainOnlySlots.get('main:niuma')
  const mainTree = mainSlot.comp({})
  const panelVnode = mainTree?.props?.children?.props ? mainTree.props.children : mainTree.children?.[0]
  const startDshSession = panelVnode?.props?.onStartSession
  assert.equal(typeof startDshSession, 'function')
  assert.equal(startDshSession('普通字符串追问'), true)
  assert.equal(mainDraft, '普通字符串追问')
  assert.equal(startDshSession({
    prompt: '结构化扩目标分析',
    resume: { id: 'res-m', title: '主简历' },
    jobs: [{ id: 'j-m1', company: 'Delta', title: 'Infra' }],
    sourceIds: ['board:delta'],
  }), true)
  assert.equal(mainStarted.length, 2)
  assert.match(mainDraft, /@\[主简历\]\(niuma-resume:res-m\)/)
  assert.match(mainDraft, /@\[Delta · Infra\]\(niuma-job:j-m1\)/)
  assert.match(mainDraft, /结构化扩目标分析/)
  globalThis.window.dispatchEvent({ type: 'niuma:source-forgotten', detail: { sourceId: 'board:delta' } })
  assert.equal(mainDraft, '', 'startDshSession structured sourceIds must scrub via bridge trackSeededDraft')

  // 5) Multi-session async startSession + sessions.list.getSnapshot() { ids } + pre-init forget + short handwritten lines preservation
  const sessionDrafts = new Map([['sess-A', 'keep-session-A-draft'], ['sess-B', '']])
  let mountedMulti = 'sess-A'
  let sessionIdsSnapshot = ['sess-A']
  const listSubscribers = new Set()
  const multiSlots = new Map()
  let pendingStartOpts = null
  const multiCleanup = apply({
    inject: (deps, fn) => (Array.isArray(deps) && deps.includes('sidebarRightTabs')
      ? fn({
        sidebarRightTabs: { register: () => () => {} },
        slots: {
          inject: (_s, f) => f(),
          register: (meta, comp) => { multiSlots.set(`${meta.name}:${meta.key || meta.id}`, { meta, comp }); return () => {} },
        },
      })
      : () => {}),
    get: k => (k === 'sidebarRight'
      ? { mounted: { getSnapshot: () => mountedMulti }, openTab() {} }
      : k === 'sidebarRightTabs'
        ? { register: () => () => {} }
        : k === 'uiWorkspace'
          ? {
            startSession: (_id, opts) => {
              pendingStartOpts = opts
            },
          }
          : k === 'sessions'
            ? {
              list: {
                getSnapshot: () => ({ ids: sessionIdsSnapshot }),
                subscribe: fn => { listSubscribers.add(fn); return () => listSubscribers.delete(fn) },
              },
              binding: sid => ({ ctx: { sid } }),
            }
            : k === 'conversation'
              ? {
                input: {
                  for: ctxObj => ({
                    state: { getSnapshot: () => ({ draft: sessionDrafts.get(ctxObj.sid) || '', occurrences: [] }) },
                    setDraft: v => { sessionDrafts.set(ctxObj.sid, v) },
                    canInsertReferences: () => ctxObj.sid !== 'sess-A',
                  }),
                  requestDraftInitialization: (b, opts) => {
                    const sid = b?.ctx?.sid || ''
                    const prev = sessionDrafts.get(sid) || ''
                    sessionDrafts.set(sid, opts?.whenDraftExists === 'append' && prev ? `${prev}\n${opts.prompt}` : (opts?.prompt || ''))
                    return 'initialized'
                  },
                },
              }
              : null),
    slots: {
      inject: (_s, f) => f(),
      register: (meta, comp) => { multiSlots.set(`${meta.name}:${meta.key || meta.id}`, { meta, comp }); return () => {} },
    },
  })
  t.after(() => { try { multiCleanup?.() } catch {} })
  const multiPane = multiSlots.get('sidebar.right.pane.tab:dsh-niuma-broker/workbench').comp({ sessionId: 'sess-A' })
  const multiWb = (Array.isArray(multiPane.children) ? multiPane.children : [multiPane.children]).find(c => typeof c?.type === 'function')
  const multiSend = multiWb?.props?.onSendPrompt
  // Case 5a: forget fires AFTER B initialized with { ids: ['sess-A', 'sess-B'] } while sess-A is mounted
  assert.equal(multiSend({
    prompt: '调查该公司近 7 天新开岗位是扩招还是补缺',
    jobs: [{ id: 'j-multi', company: 'CoMulti', title: 'Infra' }],
    sourceIds: ['board:multi'],
  }), true)
  sessionIdsSnapshot = ['sess-A', 'sess-B']
  sessionDrafts.set('sess-B', pendingStartOpts?.prompt || '')
  assert.match(sessionDrafts.get('sess-B'), /调查该公司近 7 天新开岗位是扩招还是补缺/)
  globalThis.window.dispatchEvent({ type: 'niuma:source-forgotten', detail: { sourceId: 'board:multi' } })
  assert.equal(sessionDrafts.get('sess-B'), '', 'Async new session B must be scrubbed via { ids } snapshot')
  assert.equal(sessionDrafts.get('sess-A'), 'keep-session-A-draft', 'Unrelated session A draft must stay untouched')

  // Case 5b: forget fires BEFORE B initializes asynchronously, then B initializes & list subscriber fires
  sessionIdsSnapshot = ['sess-A']
  sessionDrafts.set('sess-B', '')
  assert.equal(multiSend({
    prompt: '异步初始化前撤销的来源文本',
    jobs: [{ id: 'j-pre', company: 'PreCo', title: 'Infra' }],
    sourceIds: ['board:pre-init'],
  }), true)
  globalThis.window.dispatchEvent({ type: 'niuma:source-forgotten', detail: { sourceId: 'board:pre-init' } })
  sessionIdsSnapshot = ['sess-A', 'sess-B']
  sessionDrafts.set('sess-B', pendingStartOpts?.prompt || '')
  for (const sub of listSubscribers) sub()
  assert.equal(sessionDrafts.get('sess-B'), '', 'Pending forget must scrub B as soon as async initialization finishes')

  // Short handwritten lines ("目标岗位" / "周五约 HR") survive when edited seeded prompt is scrubbed
  sessionDrafts.set('sess-B', '目标岗位\n周五约 HR')
  mountedMulti = 'sess-B'
  const multiPaneB = multiSlots.get('sidebar.right.pane.tab:dsh-niuma-broker/workbench').comp({ sessionId: 'sess-B' })
  const multiWbB = (Array.isArray(multiPaneB.children) ? multiPaneB.children : [multiPaneB.children]).find(c => typeof c?.type === 'function')
  assert.equal(multiWbB.props.onSendPrompt({
    prompt: '请对照目标岗位 JD 帮我检查主简历并给出可落地的修改建议',
    sourceIds: ['src-tailor'],
  }), true)
  sessionDrafts.set('sess-B', sessionDrafts.get('sess-B').replace('可落地的', '可行的'))
  globalThis.window.dispatchEvent({ type: 'niuma:source-forgotten', detail: { sourceId: 'src-tailor' } })
  assert.equal(sessionDrafts.get('sess-B'), '目标岗位\n周五约 HR', 'Short handwritten lines must survive when edited seeded prompt is scrubbed')
})

test('legacy host insertIntoSession preserves unsent drafts across refs, prompts, blocked responses, opaque occurrences, quotes, and replaceSeeded', async t => {
  const { installDshNativeBridge, triggerWorkbenchJobsSend, triggerWorkbenchJobQuote, sendPromptFromBridge } = await bundleBridgeModuleForTest(t, '.ca-sb-turn-cards{}')

  const savedWindow = globalThis.window
  const savedDocument = globalThis.document
  t.after(() => {
    if (savedWindow === undefined) delete globalThis.window
    else globalThis.window = savedWindow
    if (savedDocument === undefined) delete globalThis.document
    else globalThis.document = savedDocument
  })

  globalThis.window = {
    location: { origin: 'http://localhost', href: 'http://localhost/' },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    setTimeout,
    clearTimeout,
  }
  globalThis.document = {
    head: { querySelector: () => null, appendChild() {}, removeChild() {} },
    createElement: () => ({ textContent: '', setAttribute() {}, remove() {} }),
  }

  let draftText = '我的未发送草稿'
  let occurrences = []
  let readableSnap = true
  let blockInit = false
  let useInitApi = false
  let addRefsFails = false
  let hasAddRefsApi = false
  const listeners = new Map()
  const initModes = []
  const startedPayloads = []

  globalThis.window.addEventListener = (type, fn) => {
    const arr = listeners.get(type) || []
    arr.push(fn)
    listeners.set(type, arr)
  }
  globalThis.window.removeEventListener = (type, fn) => {
    listeners.set(type, (listeners.get(type) || []).filter(f => f !== fn))
  }
  globalThis.window.dispatchEvent = evt => {
    for (const fn of listeners.get(evt?.type) || []) fn(evt)
  }

  const legacyServices = {
    sidebarRight: { mounted: { getSnapshot: () => 'sess-legacy' }, openTab() {} },
    layout: { selectPanel() {} },
    uiWorkspace: {
      startSession: (_id, opts) => {
        startedPayloads.push(opts)
        return 'sess-new'
      },
    },
    sessions: {
      binding: sid => ({ ctx: { sid } }),
      list: () => [{ id: 'sess-legacy' }],
    },
    conversation: {
      input: {
        get requestDraftInitialization() {
          return useInitApi
            ? (_b, opts) => {
              initModes.push(opts.whenDraftExists)
              if (blockInit) return 'blocked'
              draftText = opts.whenDraftExists === 'append' && draftText ? `${draftText}\n${opts.prompt}` : opts.prompt
              return 'initialized'
            }
            : undefined
        },
        for: () => ({
          get state() {
            return readableSnap ? { getSnapshot: () => ({ draft: draftText, occurrences }) } : undefined
          },
          get addReferences() {
            return hasAddRefsApi ? () => !addRefsFails : undefined
          },
          setDraft: v => { draftText = v },
          canInsertReferences: () => true,
          focus() {},
        }),
      },
    },
    sidebarRightTabs: { register: () => () => {} },
    slots: { inject: (_s, f) => f(), register: () => () => {} },
    inputTriggers: { registerSource: () => () => {} },
    uiConversation: { userText: { register: () => () => {} }, events: { register: () => () => {} } },
  }

  const cleanup = installDshNativeBridge({ get: k => legacyServices[k] ?? null, inject: (_d, fn) => fn(legacyServices), slots: legacyServices.slots })
  t.after(() => { try { cleanup?.() } catch {} })

  // 1) References-only send on legacy host appends cleanly instead of overwriting unsent draft
  const job1 = { id: 'j1', company: 'Acme', title: 'Infra' }
  assert.equal(triggerWorkbenchJobsSend([job1]), true)
  assert.match(draftText, /^我的未发送草稿\n@\[Acme · Infra\]\(niuma-job:j1\)/)

  // 2) Duplicate reference-only send with existing draft does not duplicate or overwrite
  const beforeDup = draftText
  assert.equal(triggerWorkbenchJobsSend([job1]), true)
  assert.equal(draftText, beforeDup)

  // 3) Prompt + ref on legacy host preserves existing draft, adds ref AND prompt
  draftText = '我的未发送草稿'
  assert.equal(sendPromptFromBridge({ prompt: '分析这两个岗', jobs: [{ id: 'j2', company: 'Beta', title: 'ML' }] }), true)
  assert.equal(draftText, '我的未发送草稿\n@[Beta · ML](niuma-job:j2)\n分析这两个岗')

  // 4) Native requestDraftInitialization returning 'blocked' never bypasses into setDraft
  draftText = '保留这个草稿'
  useInitApi = true
  blockInit = true
  assert.equal(sendPromptFromBridge({ prompt: '不能覆盖', jobs: [{ id: 'j3', company: 'Gamma', title: 'SRE' }] }), true)
  assert.equal(draftText, '保留这个草稿', 'Blocked native initialization must fall back to startSession, never overwrite active draft')
  assert.equal(startedPayloads.length, 1)
  useInitApi = false
  blockInit = false

  // 5) Opaque structured occurrences missing from snap.draft abort setDraft and fall back to startSession
  draftText = '纯文字'
  occurrences = [{ ref: '@[Delta · AI](niuma-job:j4)' }]
  assert.equal(sendPromptFromBridge({ prompt: '保留芯片', jobs: [{ id: 'j5', company: 'Eps', title: 'Perf' }] }), true)
  assert.equal(draftText, '纯文字', 'Raw setDraft must never drop opaque structured occurrences')
  assert.equal(startedPayloads.length, 2)
  occurrences = []

  // 6) replaceSeeded replaces only exact untouched plugin-owned raw draft, and appends once user edits whitespace
  draftText = ''
  assert.equal(sendPromptFromBridge({ prompt: '种子建议 A', replaceSeeded: true }), true)
  assert.equal(draftText, '种子建议 A')
  assert.equal(sendPromptFromBridge({ prompt: '种子建议 B', replaceSeeded: true }), true)
  assert.equal(draftText, '种子建议 B')
  draftText = '种子建议 B '
  assert.equal(sendPromptFromBridge({ prompt: '补充建议 C', replaceSeeded: true }), true)
  assert.equal(draftText, '种子建议 B \n补充建议 C')

  // 7) Legacy setDraft-only host preserves JD quote text cleanly (never silently drops quote)
  draftText = '我的对比笔记'
  assert.equal(triggerWorkbenchJobQuote({ id: 'j6', company: 'Zeta', title: 'Kernel' }, '要求熟悉 CUDA Graph'), true)
  assert.equal(draftText, '我的对比笔记\n@[Zeta · Kernel](niuma-job:j6)\n「要求熟悉 CUDA Graph」')

  // 8) Reference-only insertion never becomes replaceable by a later replaceSeeded starter
  draftText = ''
  assert.equal(triggerWorkbenchJobsSend([{ id: 'j7', company: 'Theta', title: 'ML' }]), true)
  assert.equal(sendPromptFromBridge({ prompt: '简历优化起点', replaceSeeded: true }), true)
  assert.equal(draftText, '@[Theta · ML](niuma-job:j7) \n简历优化起点', 'Reference-only draft must append starter rather than getting replaced')

  // 9) Partial failure (prompt written, addReferences() fails) degrades chip inline without double-delivering startSession AND scrubs cleanly on forget
  draftText = ''
  useInitApi = true
  hasAddRefsApi = true
  addRefsFails = true
  const startCountBeforePartial = startedPayloads.length
  assert.equal(sendPromptFromBridge({ prompt: '基于保密工作记录优化这段经历', jobs: [{ id: 'j8', company: 'Iota', title: 'Sys' }], sourceIds: ['src-partial'] }), true)
  assert.equal(startedPayloads.length, startCountBeforePartial, 'Partial addReferences failure after prompt write must never double-deliver startSession')
  assert.match(draftText, /基于保密工作记录优化这段经历/)
  assert.match(draftText, /@\[Iota · Sys\]\(niuma-job:j8\)/)
  globalThis.window.dispatchEvent({ type: 'niuma:source-forgotten', detail: { sourceId: 'src-partial' } })
  assert.equal(draftText, '', 'Prompt and inline-degraded chip written before source-forgotten must be scrubbed')
  hasAddRefsApi = false
  addRefsFails = false

  // 10) Native host preserves structured job chips across empty+chip -> replaceSeeded and seed+chip -> replaceSeeded
  useInitApi = true
  hasAddRefsApi = true
  let structuredRefs = []
  const origFor = legacyServices.conversation.input.for
  const origInit = legacyServices.conversation.input.requestDraftInitialization
  legacyServices.conversation.input = {
    requestDraftInitialization: (b, opts) => {
      initModes.push(opts.whenDraftExists)
      if (opts.whenDraftExists === 'replace') structuredRefs = []
      draftText = opts.whenDraftExists === 'append' && draftText ? `${draftText}\n${opts.prompt}` : opts.prompt
      return 'initialized'
    },
    for: () => ({
      ...origFor(),
      get state() {
        return readableSnap ? { getSnapshot: () => ({ draft: draftText, occurrences: [...structuredRefs] }) } : undefined
      },
      addReferences: refs => {
        if (addRefsFails) return false
        structuredRefs.push(...refs)
        return true
      },
    }),
  }
  draftText = ''
  structuredRefs = []
  assert.equal(triggerWorkbenchJobsSend([{ id: 'j9', company: 'Kappa', title: 'Chip' }]), true)
  assert.equal(structuredRefs.length, 1)
  assert.equal(sendPromptFromBridge({ prompt: '新起点 X', replaceSeeded: true }), true)
  assert.equal(structuredRefs.length, 1, 'Structured chip from empty draft must survive replaceSeeded')

  draftText = ''
  structuredRefs = []
  assert.equal(sendPromptFromBridge({ prompt: '起点 Y', replaceSeeded: true }), true)
  assert.equal(triggerWorkbenchJobsSend([{ id: 'j10', company: 'Lambda', title: 'Chip2' }]), true)
  assert.equal(sendPromptFromBridge({ prompt: '起点 Z', replaceSeeded: true }), true)
  assert.equal(structuredRefs.length, 1, 'Structured chip appended after owned seed must survive replaceSeeded')

  // Owned starter+chip from ResumeWorkbench still replaces cleanly with another starter
  // including real-DSH behavior where addReferences inlines chip text into snap.draft
  let inlineChipIntoDraft = false
  legacyServices.conversation.input = {
    requestDraftInitialization: (b, opts) => {
      initModes.push(opts.whenDraftExists)
      if (opts.whenDraftExists === 'replace') structuredRefs = []
      draftText = opts.whenDraftExists === 'append' && draftText ? `${draftText}\n${opts.prompt}` : opts.prompt
      return 'initialized'
    },
    for: () => ({
      ...origFor(),
      get state() {
        return readableSnap ? { getSnapshot: () => ({ draft: draftText, occurrences: [...structuredRefs] }) } : undefined
      },
      addReferences: refs => {
        if (addRefsFails) return false
        structuredRefs.push(...refs)
        if (inlineChipIntoDraft) {
          draftText = `${draftText ? `${draftText} ` : ''}${refs.map(r => r.ref).join(' ')} `
        }
        return true
      },
    }),
  }
  for (const inlineMode of [false, true]) {
    inlineChipIntoDraft = inlineMode
    draftText = ''
    structuredRefs = []
    assert.equal(sendPromptFromBridge({ prompt: '模板一', job: { id: 'j11', company: 'Mu', title: 'Old' }, replaceSeeded: true }), true)
    assert.equal(structuredRefs.length, 1)
    assert.equal(sendPromptFromBridge({ prompt: '模板二', job: { id: 'j12', company: 'Nu', title: 'New' }, replaceSeeded: true }), true)
    assert.equal(draftText, inlineMode ? '模板二 @[Nu · New](niuma-job:j12) ' : '模板二')
    assert.deepEqual(structuredRefs.map(r => r.label), ['Nu · New'])
    assert.equal(sendPromptFromBridge({ prompt: '模板三', job: { id: 'j12', company: 'Nu', title: 'New' }, replaceSeeded: true }), true)
    assert.equal(draftText, inlineMode ? '模板三 @[Nu · New](niuma-job:j12) ' : '模板三')
    assert.deepEqual(structuredRefs.map(r => r.label), ['Nu · New'])
    assert.equal(sendPromptFromBridge({ prompt: '模板三', job: { id: 'j12', company: 'Nu', title: 'New' }, replaceSeeded: true }), true)
    assert.equal(draftText, inlineMode ? '模板三 @[Nu · New](niuma-job:j12) ' : '模板三')
    assert.deepEqual(structuredRefs.map(r => r.label), ['Nu · New'])
  }
  inlineChipIntoDraft = false
  assert.equal(Boolean(origInit), true)

  // Deferred snapshot flush: both seed #1 AND replacement seed #2 lag on post-write reads while still retaining chip & ownership
  let snapReads = 0
  let staleSnapshot = { draft: '', occurrences: [] }
  legacyServices.conversation.input = {
    requestDraftInitialization: (b, opts) => {
      if (opts.whenDraftExists === 'replace') structuredRefs = []
      draftText = opts.whenDraftExists === 'append' && draftText ? `${draftText}\n${opts.prompt}` : opts.prompt
      return 'initialized'
    },
    for: () => ({
      ...origFor(),
      get state() {
        return {
          getSnapshot: () => {
            snapReads += 1
            if (snapReads <= 2) return staleSnapshot
            return { draft: draftText, occurrences: [...structuredRefs] }
          },
        }
      },
      addReferences: refs => {
        structuredRefs.push(...refs)
        draftText = `${draftText ? `${draftText} ` : ''}${refs.map(r => r.ref).join(' ')} `
        return true
      },
    }),
  }
  draftText = ''
  structuredRefs = []
  snapReads = 0
  staleSnapshot = { draft: '', occurrences: [] }
  assert.equal(sendPromptFromBridge({ prompt: '延迟模板一', job: { id: 'j13', company: 'Xi', title: 'Eng' }, replaceSeeded: true }), true)
  // Now during seed #2 replace, snapshot lags behind seed #2 and keeps returning seed #1's snapshot (with j13)!
  snapReads = 0
  staleSnapshot = { draft: draftText, occurrences: [...structuredRefs] }
  assert.equal(sendPromptFromBridge({ prompt: '延迟模板二', job: { id: 'j13', company: 'Xi', title: 'Eng' }, replaceSeeded: true }), true)
  assert.equal(draftText, '延迟模板二 @[Xi · Eng](niuma-job:j13) ')
  assert.deepEqual(structuredRefs.map(r => r.label), ['Xi · Eng'])
  // Seed #3 after catching up still recognizes ownership and replaces cleanly
  assert.equal(sendPromptFromBridge({ prompt: '延迟模板三', job: { id: 'j13', company: 'Xi', title: 'Eng' }, replaceSeeded: true }), true)
  assert.equal(draftText, '延迟模板三 @[Xi · Eng](niuma-job:j13) ')
  assert.deepEqual(structuredRefs.map(r => r.label), ['Xi · Eng'])

  // setDraft + addReferences host (no requestDraftInitialization): any opaque chip routes replaceSeeded safely to startSession without losing or duplicating chips, and failed insertQuote falls back before mutating addReferences (preserving both opaque chips and quote text)
  draftText = ''
  structuredRefs = []
  let setDraftQuoteSnapshot = { draft: '', occurrences: [] }
  legacyServices.conversation.input = {
    for: () => ({
      ...origFor(),
      get state() {
        return { getSnapshot: () => ({ draft: draftText, occurrences: [...structuredRefs] }) }
      },
      setDraft: v => { draftText = v; structuredRefs = [] },
      addReferences: refs => {
        structuredRefs.push(...refs)
        return true
      },
    }),
  }
  const startCountOpaqueSetDraft = startedPayloads.length
  assert.equal(sendPromptFromBridge({ prompt: '旧方案', job: { id: 'j14', company: 'Omicron', title: 'Sys' }, replaceSeeded: true }), true)
  assert.equal(sendPromptFromBridge({ prompt: '新方案', job: { id: 'j14', company: 'Omicron', title: 'Sys' }, replaceSeeded: true }), true)
  assert.equal(startedPayloads.length, startCountOpaqueSetDraft + 1, 'Opaque chip on setDraft-only host must route to startSession instead of risking chip loss or duplication')
  assert.deepEqual(structuredRefs.map(r => r.label), ['Omicron · Sys'])

  draftText = '我的未发笔记'
  structuredRefs = [{ ref: '@[My resume](niuma-resume:r1)', label: 'My resume' }]
  setDraftQuoteSnapshot = { draft: draftText, occurrences: [...structuredRefs] }
  legacyServices.conversation.input = {
    for: () => ({
      ...origFor(),
      get state() {
        return { getSnapshot: () => setDraftQuoteSnapshot }
      },
      setDraft: v => { draftText = v; structuredRefs = [] },
      addReferences: refs => { structuredRefs.push(...refs); return true },
      insertQuote: () => false,
    }),
  }
  const startCountFailedQuote = startedPayloads.length
  assert.equal(triggerWorkbenchJobQuote({ id: 'j16', company: 'Rho', title: 'CUDA' }, '精通 Kernel'), true)
  assert.equal(startedPayloads.length, startCountFailedQuote + 1, 'Failed insertQuote before addReferences falls back cleanly to startSession')
  assert.deepEqual(structuredRefs.map(r => r.ref), ['@[My resume](niuma-resume:r1)'], 'Failed insertQuote fallback must preserve existing opaque user chips without adding half-inserted job chip')
  assert.match(startedPayloads.at(-1).prompt, /精通 Kernel/, 'Fallback startSession must still carry the quoted JD text')

  // Lagging snapshot on setDraft + addReferences + insertQuote:
  // (a) succeeded insertQuote never gets overwritten by stale setDraft fallback when addReferences fails;
  // (b) failed addReferences + failed insertQuote with prompt preserves BOTH inline ref and inline quote together.
  let insertedQuotes = []
  let setDraftCallCount = 0
  let quoteSucceedsMock = true
  draftText = '笔记'
  structuredRefs = []
  const staleLagSnap = { draft: '笔记', occurrences: [] }
  legacyServices.conversation.input = {
    for: () => ({
      ...origFor(),
      get state() {
        return { getSnapshot: () => staleLagSnap }
      },
      setDraft: v => {
        setDraftCallCount += 1
        draftText = v
        structuredRefs = []
        insertedQuotes = []
      },
      addReferences: () => false,
      insertQuote: text => {
        if (!quoteSucceedsMock) return false
        insertedQuotes.push(text)
        return true
      },
    }),
  }
  assert.equal(triggerWorkbenchJobQuote({ id: 'j17', company: 'Sigma', title: 'AI' }, '核心调度', { prompt: '分析' }), true)
  assert.equal(setDraftCallCount, 1, 'Fallback setDraft must not run again after insertQuote succeeded under lagging snapshot')
  assert.deepEqual(insertedQuotes, ['核心调度'])

  quoteSucceedsMock = false
  setDraftCallCount = 0
  insertedQuotes = []
  draftText = '笔记'
  assert.equal(triggerWorkbenchJobQuote({ id: 'j17', company: 'Sigma', title: 'AI' }, '核心调度', { prompt: '分析' }), true)
  assert.match(draftText, /^笔记\n分析\n@\[Sigma · AI\]\(niuma-job:j17\)\n「核心调度」$/)

  // (c) Initial setDraft aborts cleanly when structured quotes exist in snapshot, and stale pre-write substring prefix does not fool fallback baseDraft
  insertedQuotes = ['已有结构化引用']
  draftText = '笔记'
  const startCountStructuredQuote = startedPayloads.length
  let quoteGuardSnap = { draft: '笔记', quotes: [...insertedQuotes], occurrences: [] }
  legacyServices.conversation.input = {
    for: () => ({
      ...origFor(),
      get state() {
        return { getSnapshot: () => quoteGuardSnap }
      },
      setDraft: v => { draftText = v; insertedQuotes = [] },
    }),
  }
  assert.equal(sendPromptFromBridge({ prompt: '追加分析' }), true)
  assert.equal(startedPayloads.length, startCountStructuredQuote + 1, 'Structured snapshot quotes must not be flattened by initial setDraft')
  assert.deepEqual(insertedQuotes, ['已有结构化引用'])

  draftText = ''
  let lagSubstrDraft = ''
  legacyServices.conversation.input = {
    for: () => ({
      ...origFor(),
      get state() {
        return { getSnapshot: () => ({ draft: lagSubstrDraft, occurrences: [] }) }
      },
      setDraft: v => { draftText = v },
      addReferences: () => false,
    }),
  }
  assert.equal(sendPromptFromBridge({ prompt: '只分析旧岗位', replaceSeeded: true }), true)
  lagSubstrDraft = '只分析旧岗位'
  assert.equal(sendPromptFromBridge({ prompt: '分析', job: { id: 'j18', company: 'Tau', title: 'LLM' }, replaceSeeded: true }), true)
  assert.equal(draftText, '分析\n@[Tau · LLM](niuma-job:j18)', 'Stale pre-write draft containing replacement substring must not clobber writtenDraftFallback')
  lagSubstrDraft = draftText
  assert.equal(sendPromptFromBridge({ prompt: '下一模板', job: { id: 'j19', company: 'Nova', title: 'SRE' }, replaceSeeded: true }), true)
  assert.equal(draftText, '下一模板\n@[Nova · SRE](niuma-job:j19)', 'Subsequent replaceSeeded after lagging degraded-ref fallback must replace cleanly without stacking old job')

  // Restore requestDraftInitialization wrapper for test 11
  legacyServices.conversation.input = {
    requestDraftInitialization: (b, opts) => {
      initModes.push(opts.whenDraftExists)
      if (opts.whenDraftExists === 'replace') structuredRefs = []
      draftText = opts.whenDraftExists === 'append' && draftText ? `${draftText}\n${opts.prompt}` : opts.prompt
      return 'initialized'
    },
    for: () => ({
      ...origFor(),
      get state() {
        return readableSnap ? { getSnapshot: () => ({ draft: draftText, occurrences: [...structuredRefs] }) } : undefined
      },
      addReferences: refs => {
        structuredRefs.push(...refs)
        return true
      },
    }),
  }

  // 11) Unreadable snapshot forces whenDraftExists: 'append' on native host (never 'replace')
  readableSnap = false
  draftText = '不可读的已有草稿'
  initModes.length = 0
  assert.equal(sendPromptFromBridge({ prompt: '安全追加' }), true)
  assert.deepEqual(initModes, ['append'])
  assert.equal(draftText, '不可读的已有草稿\n安全追加')
})

test('v0.2.0 upgrade eligibility distinguishes fresh installs from pre-v0.2.0 profiles across mutations', async t => {
  const { readFile } = await import('node:fs/promises')
  const { ProfileStore } = await import('../src/profile-store.mjs')
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

  // 1) Fresh v0.2.0 profile -> freshInstallVersion set -> upgradeEligibleFromPreV020 stays false even after adding resume/job/goal
  const freshHost = await mountHostFixture(t, { sendToModel: false })
  const freshState0 = await freshHost.callGet('state')
  assert.equal(freshState0.status, 200)
  assert.equal(freshState0.data.upgradeEligibleFromPreV020, false)
  const freshRoot0 = JSON.parse(await readFile(join(freshHost.dir, 'career-broker', 'state.json'), 'utf8'))
  assert.equal(freshRoot0.freshInstallVersion, pkg.version)

  await freshHost.callPost('action', {
    action: 'resume-import',
    title: '新用户主简历',
    text: '# 新用户\n\n## 工作经历\n- 负责增长实验与数据分析。\n',
  })
  await freshHost.callPost('action', {
    action: 'job-add',
    job: { company: 'NewCo', title: 'Growth Lead', url: 'https://newco.example/1', jd: '负责用户增长与转化优化' },
  })
  await freshHost.callPost('action', {
    action: 'configure',
    config: { goal: '上海资深商业化产品经理' },
  })
  const freshStateAfterData = await freshHost.callGet('state')
  assert.equal(freshStateAfterData.status, 200)
  assert.equal(freshStateAfterData.data.resumes.length, 1)
  assert.equal(freshStateAfterData.data.opportunities.length, 1)
  assert.equal(freshStateAfterData.data.upgradeEligibleFromPreV020, false, 'Fresh v0.2.0 profile must stay ineligible after importing resume or setting goal')
  const freshRootAfter = JSON.parse(await readFile(join(freshHost.dir, 'career-broker', 'state.json'), 'utf8'))
  assert.equal(freshRootAfter.freshInstallVersion, pkg.version, 'freshInstallVersion must survive ProfileStore commits')

  // 2) Pre-v0.2.0 state.json lacking freshInstallVersion + prior user data -> upgradeEligibleFromPreV020 === true
  const preDir = await mkdtemp(join(tmpdir(), 'niuma-prev020-state-'))
  t.after(() => rm(preDir, { recursive: true, force: true }))
  const preBrokerDir = join(preDir, 'career-broker')
  const preStore = new ProfileStore({ dir: preBrokerDir, defaultConfig: { goal: '', searchTerms: [], targetCities: [] } })
  const seededFresh = await preStore.init()
  assert.equal(seededFresh.freshInstallVersion, '0.2.0', 'Default ProfileStore.init() sets freshInstallVersion to 0.2.0')
  // Rewrite state.json to simulate pre-v0.2.0 state.json (no freshInstallVersion) with prior goal/resume
  const preDisk = JSON.parse(await readFile(join(preBrokerDir, 'state.json'), 'utf8'))
  delete preDisk.freshInstallVersion
  preDisk.config.goal = 'AI Infra'
  await writeFile(join(preBrokerDir, 'state.json'), `${JSON.stringify(preDisk)}\n`)

  const preHarness = createFetchHarness()
  const preEffects = []
  await apply({
    profileContext: { dir: preDir },
    connection: preHarness.connection,
    sessionQuery: { listSessions: async () => [], readTitleSnapshots: async () => [], readSession: async () => ({ events: [] }) },
    llm: { listProviders: () => [], listModels: async () => [] },
    tools: { register: () => () => {} },
    emit() {},
    on: () => () => {},
    provide() {},
    get: () => null,
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') preEffects.push(dispose)
      return dispose
    },
  })
  t.after(async () => { for (const fn of preEffects.splice(0)) await fn() })
  const preRes = await preHarness.dispatch('/api/career-agent/state', { method: 'GET' })
  const preState = await preRes.json()
  assert.equal(preState.upgradeEligibleFromPreV020, true, 'Pre-v0.2.0 state.json with prior user data must trigger upgrade notice')

  // Empty pre-v0.2.0 state.json with NO migration.json and NO prior user data -> false
  const emptyPreDir = await mkdtemp(join(tmpdir(), 'niuma-prev020-empty-'))
  t.after(() => rm(emptyPreDir, { recursive: true, force: true }))
  const emptyPreBrokerDir = join(emptyPreDir, 'career-broker')
  await new ProfileStore({ dir: emptyPreBrokerDir, defaultConfig: { goal: '', searchTerms: [], targetCities: [] } }).init()
  const emptyPreDisk = JSON.parse(await readFile(join(emptyPreBrokerDir, 'state.json'), 'utf8'))
  delete emptyPreDisk.freshInstallVersion
  await writeFile(join(emptyPreBrokerDir, 'state.json'), `${JSON.stringify(emptyPreDisk)}\n`)
  const emptyPreHarness = createFetchHarness()
  const emptyPreEffects = []
  await apply({
    profileContext: { dir: emptyPreDir },
    connection: emptyPreHarness.connection,
    sessionQuery: { listSessions: async () => [], readTitleSnapshots: async () => [], readSession: async () => ({ events: [] }) },
    llm: { listProviders: () => [], listModels: async () => [] },
    tools: { register: () => () => {} },
    emit() {},
    on: () => () => {},
    provide() {},
    get: () => null,
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') emptyPreEffects.push(dispose)
      return dispose
    },
  })
  t.after(async () => { for (const fn of emptyPreEffects.splice(0)) await fn() })
  const emptyPreRes = await emptyPreHarness.dispatch('/api/career-agent/state', { method: 'GET' })
  const emptyPreState = await emptyPreRes.json()
  assert.equal(emptyPreState.upgradeEligibleFromPreV020, false)

  // 3) Legacy v1 career.json + watchdog.json migration -> freshInstallVersion: null + upgradeEligibleFromPreV020 === true
  const legacyDir = await mkdtemp(join(tmpdir(), 'niuma-legacy-upgrade-'))
  t.after(() => rm(legacyDir, { recursive: true, force: true }))
  const legacyBrokerDir = join(legacyDir, 'career-broker')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(legacyBrokerDir, { recursive: true })
  await writeFile(join(legacyBrokerDir, 'career.json'), JSON.stringify({
    schemaVersion: 1,
    mode: 'observe',
    sources: [],
    preferences: { timezone: 'Asia/Shanghai', notificationHour: 20, notificationEndHour: 23, notificationsEnabled: false, allowReflections: false },
    events: [],
    evidence: [],
    reflections: [],
    resumes: [{ id: 'res-legacy-1', kind: 'import', title: 'Legacy Master', text: '# Legacy', status: 'approved', createdAt: '2026-01-01T00:00:00.000Z', evidenceIds: [] }],
    suggestions: [],
  }))
  await writeFile(join(legacyBrokerDir, 'watchdog.json'), JSON.stringify({
    version: 1,
    config: { goal: 'Senior Infra', searchTerms: [], targetCities: [] },
    opportunities: [],
    receipts: [],
  }))
  const legacyHarness = createFetchHarness()
  const legacyEffects = []
  await apply({
    profileContext: { dir: legacyDir },
    connection: legacyHarness.connection,
    sessionQuery: { listSessions: async () => [], readTitleSnapshots: async () => [], readSession: async () => ({ events: [] }) },
    llm: { listProviders: () => [], listModels: async () => [] },
    tools: { register: () => () => {} },
    emit() {},
    on: () => () => {},
    provide() {},
    get: () => null,
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') legacyEffects.push(dispose)
      return dispose
    },
  })
  t.after(async () => { for (const fn of legacyEffects.splice(0)) await fn() })
  const legacyRoot = JSON.parse(await readFile(join(legacyBrokerDir, 'state.json'), 'utf8'))
  assert.equal(legacyRoot.freshInstallVersion, null)
  const legacyRes = await legacyHarness.dispatch('/api/career-agent/state', { method: 'GET' })
  const legacyState = await legacyRes.json()
  assert.equal(legacyState.upgradeEligibleFromPreV020, true)
})

test('resolveV020UpgradeNotice, per-profile dismissal isolation, and UpgradeNoticeCard zh/en rendering', async t => {
  const { readFileSync } = await import('node:fs')
  const { pathToFileURL } = await import('node:url')
  const { build } = await import('esbuild')
  const {
    resolveV020UpgradeNotice,
    SIDEBAR_ENTRY_GUIDE_KEY,
    V020_UPGRADE_NOTICE_DISMISSED_KEY,
  } = await import('../client/shared.js')
  const storageMod = await import('../client/profile-storage.js')

  assert.deepEqual(resolveV020UpgradeNotice({ state: { upgradeEligibleFromPreV020: true }, dismissedBefore: false }), {
    show: true,
    isExistingUser: true,
  })
  assert.deepEqual(resolveV020UpgradeNotice({ state: { upgradeEligibleFromPreV020: true }, dismissedBefore: true }), {
    show: false,
    isExistingUser: true,
  })
  assert.deepEqual(resolveV020UpgradeNotice({ state: { upgradeEligibleFromPreV020: false }, dismissedBefore: false }), {
    show: false,
    isExistingUser: false,
  })
  assert.deepEqual(resolveV020UpgradeNotice({ state: null, dismissedBefore: false }), {
    show: false,
    isExistingUser: false,
  })

  // Per-profile storage isolation & independence from SIDEBAR_ENTRY_GUIDE_KEY
  const makeMemStorage = () => {
    const map = new Map()
    return {
      get length() { return map.size },
      key: idx => [...map.keys()][idx] ?? null,
      getItem: k => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)) },
      removeItem: k => { map.delete(k) },
    }
  }
  const localMem = makeMemStorage()
  const sessionMem = makeMemStorage()
  storageMod.setStorageAdaptersForTests({ local: localMem, session: sessionMem })
  t.after(() => storageMod.resetProfileStorageForTests())

  storageMod.writeProfileLocal(SIDEBAR_ENTRY_GUIDE_KEY, '1', { profileKey: 'profA' })
  assert.equal(storageMod.readProfileLocal(V020_UPGRADE_NOTICE_DISMISSED_KEY, { profileKey: 'profA' }), null,
    'Auto-marking sidebar spotlight seen must NOT dismiss v0.2.0 upgrade notice')

  storageMod.writeProfileLocal(V020_UPGRADE_NOTICE_DISMISSED_KEY, '1', { profileKey: 'profA' })
  assert.equal(storageMod.readProfileLocal(V020_UPGRADE_NOTICE_DISMISSED_KEY, { profileKey: 'profA' }), '1')
  assert.equal(storageMod.readProfileLocal(V020_UPGRADE_NOTICE_DISMISSED_KEY, { profileKey: 'profB' }), null,
    'Dismissing upgrade notice in profile A must NOT affect profile B')

  // Bundle UpgradeNoticeCard + i18n with stateful React hook shim to verify rendering & dismiss in zh & en
  const buildDir = await mkdtemp(join(tmpdir(), 'niuma-upgrade-card-'))
  t.after(() => rm(buildDir, { recursive: true, force: true }))
  const cardOut = join(buildDir, 'card.mjs')
  await build({
    stdin: {
      contents: `
        export { default as UpgradeNoticeCard } from './client/UpgradeNoticeCard.jsx'
        export { I18nProvider, setActiveLocalePreference } from './client/i18n.jsx'
        export { __reset, __rewind } from 'react'
      `,
      resolveDir: process.cwd(),
      loader: 'js',
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile: cardOut,
    plugins: [{
      name: 'mock-upgrade-card-libs',
      setup(b) {
        b.onResolve({ filter: /^\.\/profile-storage\.js$/ }, () => ({
          path: pathToFileURL(join(process.cwd(), 'client/profile-storage.js')).href,
          external: true,
        }))
        b.onResolve({ filter: /^(react|react\/jsx-runtime|@deepseek-ai\/dsh-client-ui-primitives)$/ }, args => ({
          path: args.path,
          namespace: 'mock-lib',
        }))
        b.onLoad({ filter: /.*/, namespace: 'mock-lib' }, args => {
          if (args.path === 'react') {
            return {
              contents: `
                let slots = [], idx = 0, ctxVals = new Map()
                export const __reset = () => { slots = []; idx = 0 }
                export const __rewind = () => { idx = 0 }
                export const createElement = (type, props, ...children) => ({ type, props: { ...(props || {}), children: children.length <= 1 ? children[0] : children } })
                export const Fragment = Symbol('Fragment')
                export const useState = init => {
                  const i = idx++
                  if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init
                  return [slots[i], v => { slots[i] = typeof v === 'function' ? v(slots[i]) : v }]
                }
                export const useReducer = (reducer, init) => {
                  const i = idx++
                  if (!(i in slots)) slots[i] = init
                  return [slots[i], action => { slots[i] = reducer(slots[i], action) }]
                }
                export const useEffect = () => {}
                export const useMemo = fn => fn()
                export const useCallback = fn => fn
                export const useRef = v => ({ current: v })
                export const createContext = d => {
                  const ctx = { _default: d, Provider: ({ value, children }) => { ctxVals.set(ctx, value); return children } }
                  return ctx
                }
                export const useContext = ctx => (ctxVals.has(ctx) ? ctxVals.get(ctx) : ctx?._default)
                export default { createElement, Fragment, useState, useReducer, useEffect, useMemo, useCallback, useRef, createContext, useContext }
              `,
              loader: 'js',
            }
          }
          if (args.path === 'react/jsx-runtime') {
            return {
              contents: `
                export const Fragment = Symbol('Fragment')
                export const jsx = (type, props) => ({ type, props: props || {} })
                export const jsxs = jsx
                export const jsxDEV = jsx
              `,
              loader: 'js',
            }
          }
          return {
            contents: `export const Button = ({ children, onClick, ...rest }) => ({ type: 'button', props: { ...rest, onClick, children } }); export default {}`,
            loader: 'js',
          }
        })
      },
    }],
  })
  const bundleSrc = readFileSync(cardOut, 'utf8')
  const { UpgradeNoticeCard, I18nProvider, setActiveLocalePreference, __reset, __rewind } = await import(pathToFileURL(cardOut).href)
  t.after(() => setActiveLocalePreference('auto', { persist: false }))
  // Reset local storage for clean card interaction check
  const freshLocal = makeMemStorage()
  storageMod.setStorageAdaptersForTests({ local: freshLocal, session: makeMemStorage() })

  const renderNode = node => {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map(renderNode)
    if (typeof node.type === 'function') return renderNode(node.type(node.props || {}))
    const children = node.props?.children !== undefined ? renderNode(node.props.children) : undefined
    return { ...node, props: { ...(node.props || {}), children } }
  }
  const findNodes = (node, pred, acc = []) => {
    if (!node || typeof node !== 'object') return acc
    if (Array.isArray(node)) { node.forEach(n => findNodes(n, pred, acc)); return acc }
    if (pred(node)) acc.push(node)
    if (node.props?.children !== undefined) findNodes(node.props.children, pred, acc)
    return acc
  }
  const collectText = node => {
    if (node == null || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(collectText).join(' ')
    if (typeof node === 'object') return collectText(node.props?.children)
    return ''
  }

  // Fresh profile renders nothing
  assert.ok(bundleSrc.includes('data-v020-upgrade-notice'))
  setActiveLocalePreference('zh', { persist: false })
  const freshTree = renderNode({
    type: I18nProvider,
    props: { children: { type: UpgradeNoticeCard, props: { state: { profileKey: 'profFresh', upgradeEligibleFromPreV020: false } } } },
  })
  assert.equal(findNodes(freshTree, n => n.props?.['data-v020-upgrade-notice'] === '1').length, 0)

  // Existing profile A in zh renders card with sidebar + radar copy and dismisses cleanly
  __reset()
  let dismissedProfile = ''
  const treeZh = renderNode({
    type: I18nProvider,
    props: {
      children: {
        type: UpgradeNoticeCard,
        props: {
          state: { profileKey: 'profA', upgradeEligibleFromPreV020: true },
          onDismiss: pk => { dismissedProfile = pk },
        },
      },
    },
  })
  const noticeZh = findNodes(treeZh, n => n.props?.['data-v020-upgrade-notice'] === '1')
  assert.equal(noticeZh.length, 1)
  const zhText = collectText(noticeZh[0])
  assert.match(zhText, /右侧工作台/)
  assert.match(zhText, /五维雷达图/)
  assert.match(zhText, /升级市场洞察/)
  assert.match(zhText, /dsh-duangduang-chat/)
  const btnZh = findNodes(noticeZh[0], n => n.type === 'button')[0]
  assert.equal(collectText(btnZh).trim(), '知道了')
  btnZh.props.onClick()
  assert.equal(dismissedProfile, 'profA')
  assert.equal(storageMod.readProfileLocal(V020_UPGRADE_NOTICE_DISMISSED_KEY, { profileKey: 'profA' }), '1')

  // After dismissal, re-rendering same mounted instance (via __rewind) hides the card immediately;
  // fresh mount for profB in en still renders it
  __rewind()
  const treeZhSameMount = renderNode({
    type: I18nProvider,
    props: { children: { type: UpgradeNoticeCard, props: { state: { profileKey: 'profA', upgradeEligibleFromPreV020: true } } } },
  })
  assert.equal(findNodes(treeZhSameMount, n => n.props?.['data-v020-upgrade-notice'] === '1').length, 0)

  __reset()
  setActiveLocalePreference('en', { persist: false })
  const treeEn = renderNode({
    type: I18nProvider,
    props: { children: { type: UpgradeNoticeCard, props: { state: { profileKey: 'profB', upgradeEligibleFromPreV020: true } } } },
  })
  const noticeEn = findNodes(treeEn, n => n.props?.['data-v020-upgrade-notice'] === '1')
  assert.equal(noticeEn.length, 1)
  const enText = collectText(noticeEn[0])
  assert.match(enText, /Right Sidebar/)
  assert.match(enText, /5-axis radar chart/)
  assert.match(enText, /Market Insights replaces the 5-axis radar chart/)
  assert.match(enText, /dsh-duangduang-chat/)
  assert.equal(collectText(findNodes(noticeEn[0], n => n.type === 'button')[0]).trim(), 'Got it')

  const indexSrc = readFileSync(new URL('../client/index.jsx', import.meta.url), 'utf8')
  assert.match(indexSrc, /UpgradeNoticeCard/)
  assert.match(indexSrc, /inlineUpgradeActive/)
})

test('evidence-source falls back cleanly to sourceRef when dsh-session evidence omits eventId or session event is gone', async t => {
  const { callPost, dir } = await mountHostFixture(t)
  const { ProfileStore } = await import('../src/profile-store.mjs')
  const store = new ProfileStore({ dir: join(dir, 'career-broker') })
  await store.init()
  await store.transact(st => {
    st.career.mode = 'observe'
    st.career.sources = [
      { id: 'dsh-session', kind: 'chat', name: 'DSH 会话', enabled: true, projects: ['workspace:work'] },
    ]
    st.career.evidence = [
      {
        id: 'ev-no-event-id',
        sourceId: 'dsh-session',
        projectId: 'workspace:work',
        title: 'Volcano 碎片回收上线',
        summary: '晚高峰碎片率 19% -> 7.5%',
        sourceRef: '昨晚压测通过：Volcano 队列权重抢占落地，碎片率从 19% 降到 7.5%。',
        status: 'pending',
        shareable: false,
        createdAt: '2026-12-05T10:00:00.000Z',
      },
      {
        id: 'ev-stale-event-id',
        sourceId: 'dsh-session',
        projectId: 'workspace:work',
        eventId: 'session-gone:42',
        title: 'Firecracker 预热池',
        summary: '冷启动 P99 1.4s -> 220ms',
        sourceRef: 'Firecracker 快照预热池灰度完成，P99 降到 220ms。',
        status: 'pending',
        shareable: false,
        createdAt: '2026-12-05T11:00:00.000Z',
      },
    ]
    return st
  })

  const r1 = await callPost('action', { action: 'evidence-source', id: 'ev-no-event-id' })
  assert.equal(r1.status, 200)
  assert.equal(r1.data?.result?.text, '昨晚压测通过：Volcano 队列权重抢占落地，碎片率从 19% 降到 7.5%。')

  const r2 = await callPost('action', { action: 'evidence-source', id: 'ev-stale-event-id' })
  assert.equal(r2.status, 200)
  assert.equal(r2.data?.result?.text, 'Firecracker 快照预热池灰度完成，P99 降到 220ms。')
})

test('inspectResumeTool omits deselected-workspace evidence and proposeResumeEdits rejects citing it', async t => {
  const { registeredTools, callPost } = await mountHostFixture(t, { sendToModel: true })

  await callPost('action', {
    action: 'configure',
    config: { mode: 'observe', sources: [{ id: 'github', projects: ['proj-keep', 'proj-drop'] }] },
  })
  const keepIng = await callPost('action', {
    action: 'ingest',
    event: {
      id: 'ev-keep-1',
      sourceId: 'github',
      projectId: 'proj-keep',
      kind: 'commit',
      occurredAt: '2026-12-01T10:00:00.000Z',
      evidence: [{ title: 'KEEP_WORKSPACE_EV_TITLE', text: 'Optimized scheduler queue latency' }],
    },
  })
  const dropIng = await callPost('action', {
    action: 'ingest',
    event: {
      id: 'ev-drop-1',
      sourceId: 'github',
      projectId: 'proj-drop',
      kind: 'commit',
      occurredAt: '2026-12-01T11:00:00.000Z',
      evidence: [{ title: 'DROPPED_WORKSPACE_EV_TITLE', text: 'Built internal profiler in dropped project' }],
    },
  })
  const keepEvId = keepIng.data.result?.evidence?.[0]?.id
  const dropEvId = dropIng.data.result?.evidence?.[0]?.id
  assert.ok(keepEvId && dropEvId)
  await callPost('action', { action: 'review', id: keepEvId, decision: 'approve', shareable: true })
  await callPost('action', { action: 'review', id: dropEvId, decision: 'approve', shareable: true })

  const imp = await callPost('action', {
    action: 'resume-import',
    title: '主简历',
    text: '# 林予安\n\n## 工作经历\n- 负责分布式训练调度模块研发与优化。\n',
  })
  assert.equal(imp.status, 200)
  const resumeId = imp.data.result?.id
  assert.ok(resumeId)

  const inspectBefore = JSON.parse(await registeredTools.get('career_broker_inspect_resume').execute({ resumeId }))
  assert.ok(inspectBefore.shareableEvidence.some(e => e.id === keepEvId))
  assert.ok(inspectBefore.shareableEvidence.some(e => e.id === dropEvId))

  // Deselect proj-drop from github source
  await callPost('action', {
    action: 'configure',
    config: { sources: [{ id: 'github', projects: ['proj-keep'] }] },
  })

  const inspectAfter = JSON.parse(await registeredTools.get('career_broker_inspect_resume').execute({ resumeId }))
  assert.ok(inspectAfter.shareableEvidence.some(e => e.id === keepEvId), 'kept project evidence remains visible')
  assert.ok(!inspectAfter.shareableEvidence.some(e => e.id === dropEvId), 'deselected project evidence must be omitted')
  assert.doesNotMatch(JSON.stringify(inspectAfter), /DROPPED_WORKSPACE_EV_TITLE/)

  const proposeDrop = JSON.parse(await registeredTools.get('career_broker_propose_resume_edits').execute({
    resumeId: inspectAfter.resumeId,
    baseHash: inspectAfter.baseHash,
    edits: [{
      originalLine: '- 负责分布式训练调度模块研发与优化。',
      proposedLine: '负责分布式训练调度模块研发与架构优化。',
      evidenceId: dropEvId,
    }],
  }))
  assert.equal(proposeDrop.acceptedCount, 0)
  assert.equal(proposeDrop.rejectedCount, 1)
  assert.match(String(proposeDrop.rejectedReasons?.[0] || ''), /未批准|未授权/)

  const proposeKeep = JSON.parse(await registeredTools.get('career_broker_propose_resume_edits').execute({
    resumeId: inspectAfter.resumeId,
    baseHash: inspectAfter.baseHash,
    edits: [{
      originalLine: '- 负责分布式训练调度模块研发与优化。',
      proposedLine: '负责分布式训练调度模块研发与架构优化。',
      evidenceId: keepEvId,
    }],
  }))
  assert.equal(proposeKeep.acceptedCount, 1)
  assert.equal(proposeKeep.rejectedCount, 0)
})

test('concurrent applyResumeProposal from two host inspectors on an autosaved draft yields one 409 REVISION_CHANGED without lost update', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'niuma-concurrent-apply-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { CareerStore } = await import('../src/career.mjs')
  const { createHostInspector } = await import('../src/host-inspector.mjs')

  const store = new CareerStore({ file: join(dir, 'career.json') })
  const base = await store.importResume({
    title: '主简历',
    text: '# 林予安\n\n## 工作经历\n- 负责分布式训练调度模块研发。\n- 负责推理服务弹性扩缩容模块。\n',
  })
  const draft = await store.reviseResume(base.id, {
    text: '# 林予安\n\n## 工作经历\n- 负责分布式训练调度模块研发。\n- 负责推理服务弹性扩缩容模块。\n',
    autoSaved: true,
  })
  assert.equal(draft.status, 'pending')
  assert.equal(draft.autoSaved, true)

  const makeInspector = () => createHostInspector({
    store,
    getControl: () => ({ opportunities: [], receipts: [], jobFeedback: {}, jobNotes: {} }),
    exclusive: fn => fn(),
  })
  const inspectorA = makeInspector()
  const inspectorB = makeInspector()

  const snapA = await inspectorA.buildResumeSnapshot(draft.id)
  const snapB = await inspectorB.buildResumeSnapshot(draft.id)
  assert.equal(snapA.resume.baseHash, snapB.resume.baseHash)

  const stagedA = await inspectorA.stageResumeProposal({
    resumeId: draft.id,
    baseHash: snapA.resume.baseHash,
    edits: [{ originalLine: '- 负责分布式训练调度模块研发。', proposedLine: '主导分布式训练调度模块研发与落地。', reason: 'A' }],
  })
  const stagedB = await inspectorB.stageResumeProposal({
    resumeId: draft.id,
    baseHash: snapB.resume.baseHash,
    edits: [{ originalLine: '- 负责推理服务弹性扩缩容模块。', proposedLine: '主导推理服务弹性扩缩容模块设计与交付。', reason: 'B' }],
  })
  assert.equal(stagedA.acceptedCount, 1)
  assert.equal(stagedB.acceptedCount, 1)

  const settled = await Promise.allSettled([
    inspectorA.applyResumeProposal({ proposalId: stagedA.proposal.id, baseHash: snapA.resume.baseHash }),
    inspectorB.applyResumeProposal({ proposalId: stagedB.proposal.id, baseHash: snapB.resume.baseHash }),
  ])
  const fulfilled = settled.filter(r => r.status === 'fulfilled')
  const rejected = settled.filter(r => r.status === 'rejected')
  assert.equal(fulfilled.length, 1)
  assert.equal(rejected.length, 1)
  assert.equal(rejected[0].reason?.status, 409)
  assert.equal(rejected[0].reason?.code, 'REVISION_CHANGED')

  const finalText = await store.previewResume(draft.id)
  const winnerIsA = settled[0].status === 'fulfilled'
  if (winnerIsA) {
    assert.match(finalText, /主导分布式训练调度模块研发与落地。/)
    assert.match(finalText, /- 负责推理服务弹性扩缩容模块。/)
    assert.doesNotMatch(finalText, /主导推理服务弹性扩缩容模块设计与交付。/)
    assert.equal((await inspectorB.buildResumeSnapshot(draft.id)).pendingProposal, null)
  } else {
    assert.match(finalText, /- 负责分布式训练调度模块研发。/)
    assert.match(finalText, /主导推理服务弹性扩缩容模块设计与交付。/)
    assert.doesNotMatch(finalText, /主导分布式训练调度模块研发与落地。/)
    assert.equal((await inspectorA.buildResumeSnapshot(draft.id)).pendingProposal, null)
  }
})

test('dynamic workspace scope and revoked manual source obey single authorization source across tools, chat, discovery, job-intel, and jd-probe', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'niuma-dyn-auth-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const harness = createFetchHarness()
  const registeredTools = new Map()
  const effects = []
  const capturedPrompts = []
  const workspaceRegistry = new Map([['ws-core', { id: 'ws-core', name: 'Core', sessionIds: ['sess-dyn-1'] }]])
  const { ProfileStore } = await import('../src/profile-store.mjs')
  const preStore = new ProfileStore({ dir: join(dir, 'career-broker') })
  await preStore.init()
  const dynEvId = 'ev-dyn-1'
  const manGrantedId = 'ev-man-granted'
  const manNarrowedOutId = 'ev-man-narrowed-out'
  const manLegacyNoProjId = 'ev-man-legacy-noproj'
  await preStore.transact(st => {
    st.career.mode = 'observe'
    st.career.sources = [
      { id: 'dsh-session', kind: 'chat', name: 'DSH 会话', enabled: true, projects: ['workspace:ws-core'] },
      { id: 'manual', kind: 'manual', name: 'Manual', enabled: true, projects: ['proj-keep'] },
    ]
    st.career.evidence = [
      {
        id: dynEvId,
        sourceId: 'dsh-session',
        projectId: 'sess-dyn-1',
        title: 'DYNAMIC_WORKSPACE_EVIDENCE_OK',
        text: 'Optimized CUDA Graph scheduling in dynamic workspace.',
        status: 'approved',
        shareable: true,
        createdAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: manGrantedId,
        sourceId: 'manual',
        projectId: 'proj-keep',
        title: 'GRANTED_MANUAL_KEEP',
        text: 'Kept manual achievement with TritonKernel.',
        status: 'approved',
        shareable: true,
        createdAt: '2026-12-01T10:30:00.000Z',
      },
      {
        id: manNarrowedOutId,
        sourceId: 'manual',
        projectId: 'proj-dropped',
        title: 'NARROWED_OUT_MANUAL_SECRET',
        text: 'Removed project achievement with RevokedZebra.',
        status: 'approved',
        shareable: true,
        createdAt: '2026-12-01T11:00:00.000Z',
      },
      {
        id: manLegacyNoProjId,
        sourceId: 'manual',
        title: 'LEGACY_NO_PROJECT_MANUAL',
        text: 'Legacy entry lacking projectId while manual is project-scoped.',
        status: 'approved',
        shareable: true,
        createdAt: '2026-12-01T11:05:00.000Z',
      },
    ]
    return st
  })

  const ctx = {
    profileContext: { dir },
    connection: harness.connection,
    workspaceRegistry,
    web: {
      search: async () => ({
        sources: [{ title: 'Roles', url: 'https://unknowncorp.example/jobs', snippet: 'Infra Engineer' }],
      }),
    },
    sessionQuery: {
      listSessions: async () => [],
      readTitleSnapshots: async () => [],
      readSession: async () => ({ events: [] }),
    },
    llm: {
      listProviders: () => [{ id: 'mock', name: 'Mock' }],
      listModels: async () => [{ provider: 'mock', id: 'fast', label: 'Fast' }],
      prepareCall: async () => ({
        model: { provider: 'mock', id: 'fast' },
        async *stream(req) {
          capturedPrompts.push(JSON.stringify(req))
          const userMsg = req.messages?.[0]?.content?.[0]?.text || ''
          if (req.system && String(req.system).includes('resume')) {
            yield { type: 'text-delta', text: 'Reviewed.' }
          } else if (userMsg.includes('"term"')) {
            yield {
              type: 'text-delta',
              text: JSON.stringify({
                summary: 'CUDA 核心调优速查',
                whyItMatters: '核心门槛',
                bridgeToYou: '可迁移',
                interviewQuestions: ['如何压低延迟？'],
                studyTip: '复习流式执行',
              }),
            }
          } else if (userMsg.includes('"workEvidence"')) {
            yield {
              type: 'text-delta',
              text: JSON.stringify({ directions: [{ label: 'Infra', query: 'CUDA', reason: 'Fit' }], keywords: ['CUDA'] }),
            }
          } else if (userMsg.includes('"newEvidence"')) {
            yield {
              type: 'text-delta',
              text: JSON.stringify({
                markdown: '# 林予安\n\n## 工作经历\n- 负责 CUDA 推理引擎调度优化。\n- Kept manual achievement with TritonKernel.\n',
                summary: '合并授权成果',
                placements: [],
              }),
            }
          } else if (userMsg.includes('"results"')) {
            yield { type: 'text-delta', text: JSON.stringify({ jobs: [] }) }
          } else {
            yield {
              type: 'text-delta',
              text: JSON.stringify({
                roleRealism: '偏核心推理平台',
                verdict: '',
                insights: [],
                riskNotes: [],
                diligence: [],
              }),
            }
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    },
    tools: {
      register(def) {
        registeredTools.set(def.name, def)
        return () => registeredTools.delete(def.name)
      },
    },
    emit() {},
    on() { return () => {} },
    provide() {},
    get(key) {
      if (key === 'tools') return ctx.tools
      if (key === 'workspaceRegistry') return ctx.workspaceRegistry
      if (key === 'web') return ctx.web
      return null
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return dispose
    },
  }

  await apply(ctx)
  t.after(async () => {
    for (const fn of effects.splice(0)) await fn()
  })

  const callPost = async (body, path = 'action') => {
    const res = await harness.dispatch(`/api/career-agent/${path}`, {
      method: 'POST',
      headers: { 'x-career-agent': '1' },
      body: JSON.stringify(body),
    })
    return { status: res.status, text: await res.text() }
  }
  const parseJson = res => JSON.parse(res.text)

  await callPost({
    action: 'configure',
    config: { sendToModel: true, model: 'mock:fast' },
  })

  const imp = parseJson(await callPost({
    action: 'resume-import',
    title: '动态授权简历',
    text: '# 林予安\n\n## 工作经历\n- 负责 CUDA 推理引擎调度优化。\n',
  }))
  await callPost({ action: 'resume-review', id: imp.result.id, decision: 'approve' })

  const jobRes = parseJson(await callPost({
    action: 'job-add',
    job: {
      company: 'TensorCo',
      title: 'CUDA Infra Engineer',
      location: 'Shanghai',
      url: 'https://tensorco.example.com/jobs/1',
      jd: '负责 CUDA 图调度与高性能推理优化，要求熟练掌握 GPU 内核和容器调优。',
    },
  }))
  const jobId = jobRes.result.id

  const inspectOut = JSON.parse(await registeredTools.get('career_broker_inspect_resume').execute({ resumeId: imp.result.id }))
  assert.ok(inspectOut.shareableEvidence.some(e => e.id === dynEvId), 'Dynamic workspace evidence must be visible in inspect_resume')
  assert.ok(inspectOut.shareableEvidence.some(e => e.id === manGrantedId), 'Granted manual project must be visible')
  assert.equal(inspectOut.shareableEvidence.some(e => e.id === manNarrowedOutId), false, 'Narrowed-out manual project must be omitted from inspect_resume')
  assert.equal(inspectOut.shareableEvidence.some(e => e.id === manLegacyNoProjId), false, 'Legacy entry without projectId must be omitted when manual is project-scoped')

  const proposeDyn = JSON.parse(await registeredTools.get('career_broker_propose_resume_edits').execute({
    resumeId: inspectOut.resumeId,
    baseHash: inspectOut.baseHash,
    edits: [{
      originalLine: '- 负责 CUDA 推理引擎调度优化。',
      proposedLine: '主导 CUDA 推理引擎调度与性能调优。',
      evidenceId: dynEvId,
    }],
  }))
  assert.equal(proposeDyn.acceptedCount, 1)

  const proposeNarrowedOut = JSON.parse(await registeredTools.get('career_broker_propose_resume_edits').execute({
    resumeId: inspectOut.resumeId,
    baseHash: inspectOut.baseHash,
    edits: [{
      originalLine: '- 负责 CUDA 推理引擎调度优化。',
      proposedLine: '优化 CUDA 推理引擎与容器性能。',
      evidenceId: manNarrowedOutId,
    }],
  }))
  assert.equal(proposeNarrowedOut.acceptedCount, 0)

  await callPost({ action: 'job-intel', id: jobId })
  await callPost({ action: 'jd-probe', id: jobId, term: 'CUDA' })
  await callPost({ markdown: '# 林予安\n\n## 工作经历\n- 负责 CUDA 推理引擎调度优化。', message: '帮我看下', locale: 'zh' }, 'resume-chat')
  await callPost({ force: true, explicitInteractive: true }, 'suggest-directions')
  await callPost({ action: 'company-search-jobs', company: 'UnknownZebraCo', careersUrl: 'https://unknowncorp.example/jobs' })

  assert.equal(capturedPrompts.length, 5)
  for (const promptText of capturedPrompts.slice(0, 4)) {
    assert.match(promptText, /DYNAMIC_WORKSPACE_EVIDENCE_OK/)
    assert.match(promptText, /GRANTED_MANUAL_KEEP/)
    assert.doesNotMatch(promptText, /NARROWED_OUT_MANUAL_SECRET|RevokedZebra/)
  }
  assert.match(capturedPrompts[4], /TritonKernel/)
  assert.doesNotMatch(capturedPrompts[4], /RevokedZebra/)

  const genRes = parseJson(await callPost({ action: 'resume-generate', baseId: imp.result.id }))
  assert.ok(genRes.result?.id, 'resume-generate must succeed using only granted manual project + dynamic workspace evidence')
  assert.doesNotMatch(JSON.stringify(genRes.result), /NARROWED_OUT_MANUAL_SECRET|RevokedZebra|LEGACY_NO_PROJECT_MANUAL/)

  // Removing the session from dynamic workspace must immediately block resume-chat & suggest-directions
  capturedPrompts.length = 0
  workspaceRegistry.set('ws-core', { id: 'ws-core', name: 'Core', sessionIds: [] })
  await callPost({ markdown: '# 林予安\n\n## 工作经历\n- 负责 CUDA 推理引擎调度优化。', message: '再帮我看下', locale: 'zh' }, 'resume-chat')
  await callPost({ force: true, explicitInteractive: true }, 'suggest-directions')
  assert.equal(capturedPrompts.length, 2)
  for (const promptText of capturedPrompts) {
    assert.doesNotMatch(promptText, /DYNAMIC_WORKSPACE_EVIDENCE_OK/)
    assert.doesNotMatch(promptText, /NARROWED_OUT_MANUAL_SECRET|RevokedZebra/)
  }
})

test('in-flight job-intel and jd-probe reject stale writes when JD changes before commit', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'niuma-stale-inflight-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const harness = createFetchHarness()
  const effects = []
  let gateResolve = null

  const ctx = {
    profileContext: { dir },
    connection: harness.connection,
    sessionQuery: { listSessions: async () => [], readTitleSnapshots: async () => [], readSession: async () => ({ events: [] }) },
    llm: {
      listProviders: () => [{ id: 'mock', name: 'Mock' }],
      listModels: async () => [{ provider: 'mock', id: 'fast', label: 'Fast' }],
      prepareCall: async () => ({
        model: { provider: 'mock', id: 'fast' },
        async *stream(req) {
          await new Promise(resolve => { gateResolve = resolve })
          const text = req.messages?.[0]?.content?.[0]?.text || ''
          yield {
            type: 'text-delta',
            text: text.includes('"term"')
              ? JSON.stringify({ summary: '旧版速查', whyItMatters: 'Old', bridgeToYou: 'Old', interviewQuestions: ['Old?'], studyTip: 'Old' })
              : JSON.stringify({ roleRealism: '旧版拆解', verdict: '', insights: [], riskNotes: [], diligence: [] }),
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    },
    emit() {},
    on() { return () => {} },
    provide() {},
    get() { return null },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return dispose
    },
  }

  await apply(ctx)
  t.after(async () => {
    for (const fn of effects.splice(0)) await fn()
  })

  const callPost = async body => {
    const res = await harness.dispatch('/api/career-agent/action', {
      method: 'POST',
      headers: { 'x-career-agent': '1' },
      body: JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() }
  }
  const callGet = async path => {
    const res = await harness.dispatch(`/api/career-agent/${path}`, { method: 'GET' })
    return { status: res.status, data: await res.json() }
  }

  await callPost({ action: 'configure', config: { sendToModel: true, model: 'mock:fast' } })
  const jobRes = await callPost({
    action: 'job-add',
    job: {
      company: 'InflightCo',
      title: 'Kernel Engineer',
      url: 'https://inflight.example.com/jobs/1',
      jd: '旧版 JD：Linux 网络协议栈维护。',
    },
  })
  const jobId = jobRes.data.result.id

  const inflightIntel = callPost({ action: 'job-intel', id: jobId })
  while (!gateResolve) await new Promise(r => setTimeout(r, 5))
  await callPost({
    action: 'job-add',
    job: {
      company: 'InflightCo',
      title: 'Kernel Engineer',
      url: 'https://inflight.example.com/jobs/1',
      jd: '新版 JD：RDMA 与高性能分布式传输研发。',
    },
  })
  const releaseIntel = gateResolve
  gateResolve = null
  releaseIntel()
  const intelRes = await inflightIntel
  assert.equal(intelRes.status, 400)

  const inflightProbe = callPost({ action: 'jd-probe', id: jobId, term: 'RDMA' })
  while (!gateResolve) await new Promise(r => setTimeout(r, 5))
  await callPost({
    action: 'job-add',
    job: {
      company: 'InflightCo',
      title: 'Kernel Engineer',
      url: 'https://inflight.example.com/jobs/1',
      jd: '第三版 JD：GPU P2P Direct RDMA 内核调优。',
    },
  })
  const releaseProbe = gateResolve
  gateResolve = null
  releaseProbe()
  const probeRes = await inflightProbe
  assert.equal(probeRes.status, 400)

  const stateRes = await callGet('state')
  const liveJob = stateRes.data.opportunities.find(o => o.id === jobId)
  assert.equal(liveJob.intel, null)
  assert.deepEqual(liveJob.probes, [])
})

test('JD update invalidates stale intels and jdProbes alongside jobMatches while preserving untouched jobs', async () => {
  const { mergeBoards } = await import('../src/host-watch.mjs')

  const state = {
    config: { boards: [{ provider: 'greenhouse', slug: 'acme' }], searchTerms: [] },
    opportunities: [
      {
        id: 'greenhouse:acme:1',
        sourceId: 'greenhouse:acme',
        provider: 'greenhouse',
        company: 'Acme',
        title: 'GPU Engineer',
        jd: '旧版 JD 描述，偏基础监控维护。',
        firstSeenAt: '2026-12-01T00:00:00.000Z',
        verifiedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'greenhouse:acme:2',
        sourceId: 'greenhouse:acme',
        provider: 'greenhouse',
        company: 'Acme',
        title: 'Unchanged Role',
        jd: '完全未变的岗位 JD 正文。',
        firstSeenAt: '2026-12-01T00:00:00.000Z',
        verifiedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    jobMatches: {
      'greenhouse:acme:2': { tier: 'good', fingerprint: 'fp' },
    },
    intels: [
      { opportunityId: 'greenhouse:acme:1', roleRealism: '旧版拆解结论' },
      { opportunityId: 'greenhouse:acme:2', roleRealism: '保留的拆解结论' },
    ],
    jdProbes: {
      'greenhouse:acme:1::prometheus': { key: 'greenhouse:acme:1::prometheus', opportunityId: 'greenhouse:acme:1', summary: '旧版速查' },
      'greenhouse:acme:2::cuda': { key: 'greenhouse:acme:2::cuda', opportunityId: 'greenhouse:acme:2', summary: '保留的速查' },
    },
    receipts: [],
    jobFeedback: {},
    jobNotes: {},
  }

  const res = mergeBoards(state, {
    results: [{ sourceId: 'greenhouse:acme', status: 'ok', count: 2, complete: true }],
    opportunities: [
      {
        id: 'greenhouse:acme:1',
        sourceId: 'greenhouse:acme',
        provider: 'greenhouse',
        company: 'Acme',
        title: 'GPU Engineer',
        jd: '新版 JD 描述：改为千卡 vLLM 推理引擎调优。',
        firstSeenAt: '2026-12-02T00:00:00.000Z',
        verifiedAt: '2026-12-02T00:00:00.000Z',
      },
      {
        id: 'greenhouse:acme:2',
        sourceId: 'greenhouse:acme',
        provider: 'greenhouse',
        company: 'Acme',
        title: 'Unchanged Role',
        jd: '完全未变的岗位 JD 正文。',
        firstSeenAt: '2026-12-02T00:00:00.000Z',
        verifiedAt: '2026-12-02T00:00:00.000Z',
      },
    ],
  })

  assert.equal(res.jdChanged, true)
  assert.equal(res.matchInvalidated, false, 'Empty jobMatches for changed job must not falsely report matchInvalidated')
  assert.equal(state.intels.some(r => r.opportunityId === 'greenhouse:acme:1'), false, 'Changed JD must clear stale intels even when jobMatches had no entry')
  assert.equal(state.jdProbes['greenhouse:acme:1::prometheus'], undefined, 'Changed JD must clear stale jdProbes')
  assert.equal(state.intels.some(r => r.opportunityId === 'greenhouse:acme:2'), true, 'Unchanged JD must keep intels')
  assert.ok(state.jdProbes['greenhouse:acme:2::cuda'], 'Unchanged JD must keep jdProbes')
})

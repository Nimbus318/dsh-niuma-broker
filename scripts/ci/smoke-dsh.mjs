import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const [archivePath, runtimeDir] = process.argv.slice(2)
assert(archivePath && runtimeDir, 'Usage: node scripts/ci/smoke-dsh.mjs <package.tgz> <DSH runtime directory>')
const archive = resolve(archivePath)
const cli = resolve(runtimeDir, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const isWindows = process.platform === 'win32'
const scratch = await mkdtemp(join(tmpdir(), 'niuma-dsh-ci-'))
const home = join(scratch, 'home')
const workspace = join(scratch, 'empty-workspace')
const profile = 'release-smoke'
const profileArgs = ['--profile', profile]
const apiPath = '/api/career-agent/'
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|PNPM_HOME|COREPACK_HOME|NODE_EXTRA_CA_CERTS|LANG|LC_ALL|LOGNAME|SHELL|USER|CI)$/i.test(key),
))

// Give the host only disposable data directories and the credentials for the loopback mock.
const pathKey = Object.keys(env).find((key) => /^path$/i.test(key)) || 'PATH'
env[pathKey] = [dirname(process.execPath), env[pathKey]].filter(Boolean).join(delimiter)
Object.assign(env, {
  HOME: home,
  USERPROFILE: home,
  DSH_HOME: home,
  DSH_TELEMETRY_DISABLED: '1',
  TMPDIR: join(scratch, 'tmp'),
  TEMP: join(scratch, 'tmp'),
  TMP: join(scratch, 'tmp'),
  NO_COLOR: '1',
  NO_PROXY: 'localhost,127.0.0.1',
  npm_config_registry: 'https://registry.npmjs.org',
  QA_STREAM_TEST_KEY: 'synthetic-key',
})
if (isWindows) {
  env.APPDATA = join(home, 'AppData', 'Roaming')
  env.LOCALAPPDATA = join(home, 'AppData', 'Local')
}

const requestedModelBodies = []
const model = 'qa-local:qa-stream'
const mock = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    response.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  requestedModelBodies.push(Buffer.concat(chunks).toString('utf8'))
  const content = JSON.stringify({
    title: 'QA mock accepted',
    markdown: '# QA mock accepted\n\n## Experience\n- Synthesized from the intentionally synthetic local fixture.',
  })
  const reply = { id: 'chatcmpl-qa', object: 'chat.completion.chunk', created: 1, model: 'qa-stream' }
  const delta = { index: 0, delta: { role: 'assistant', content }, finish_reason: null }
  const done = { index: 0, delta: {}, finish_reason: 'stop' }
  response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' })
  response.end(`data: ${JSON.stringify({ ...reply, choices: [delta] })}\n\ndata: ${JSON.stringify({ ...reply, choices: [done] })}\n\ndata: [DONE]\n\n`)
})

const txt = { name: 'resume-plain.txt', visible: ['测试候选人', 'GPU 调度'] }

const cleanLog = (value) => value.replace(/\u001b\[[0-9;]*m/g, '')
const redact = (value) => cleanLog(value).replace(/(\?token=)[^\s]+/g, '$1[redacted]')

function runCli(args) {
  try {
    return execFileSync(process.execPath, [cli, ...args], {
      cwd: workspace, env, encoding: 'utf8', timeout: 120_000, windowsHide: true,
      maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch (error) {
    throw new Error(`DSH ${args[0]} failed: ${redact(`${error.stdout || ''}\n${error.stderr || error.message}`).slice(-6000)}`)
  }
}

let host
async function stopHost() {
  if (!host) return
  const child = host
  host = undefined
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  if (isWindows) {
    const taskkill = join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', 'taskkill.exe')
    try {
      execFileSync(taskkill, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore', timeout: 8_000 })
    } catch (error) {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      else if (error.code !== 'ESRCH') throw error
    }
  } else {
    process.kill(-child.pid, 'SIGTERM')
  }
  if (await Promise.race([exited.then(() => true), delay(6_000, false, { ref: false })])) return
  if (isWindows) child.kill()
  else process.kill(-child.pid, 'SIGKILL')
  assert(await Promise.race([exited.then(() => true), delay(4_000, false, { ref: false })]), 'DSH host did not stop')
}

async function startHost(patch, pArgs = profileArgs) {
  host = spawn(process.execPath, [cli, ...pArgs, '--patch', patch, '--no-open', '--port', '0'], {
    cwd: workspace, env, stdio: ['ignore', 'pipe', 'pipe'], detached: !isWindows, windowsHide: true,
  })
  let log = ''
  const append = (chunk) => { log = (log + chunk).slice(-24_000) }
  for (const stream of [host.stdout, host.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', append)
  }
  let launchError
  host.on('error', (error) => { launchError = error })
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline && !launchError && host.exitCode === null && host.signalCode === null) {
    const entry = cleanLog(log).match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+\/[^\s]*\?token=[^\s]+/)?.[0]
    if (entry) {
      const origin = new URL(entry).origin
      const response = await fetch(entry, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
      const cookie = response.headers.getSetCookie().map((value) => value.split(';', 1)[0]).join('; ')
      assert(cookie, 'DSH Web did not set a session cookie')
      const landing = response.status === 302 || response.status === 303
        ? await fetch(origin, { headers: { cookie }, signal: AbortSignal.timeout(10_000) })
        : response
      assert.equal(landing.status, 200, 'DSH Web login')
      assert.match(await landing.text(), /<html/i, 'DSH Web returned no HTML')
      return { origin, cookie }
    }
    await delay(120)
  }
  throw new Error(`DSH Web could not start: ${patch}\n${redact(`${launchError?.message || ''}\n${log}`).slice(-6000)}`)
}

function request({ origin, cookie }, route, data) {
  const headers = { 'x-career-agent': '1', 'x-career-locale': 'en' }
  if (cookie) headers.cookie = cookie
  if (data !== undefined) headers['content-type'] = 'application/json'
  return fetch(origin + apiPath + route, {
    headers, method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data),
    redirect: 'manual', signal: AbortSignal.timeout(90_000),
  })
}

async function checked(session, route, data) {
  const response = await request(session, route, data)
  const body = await response.text()
  assert.equal(response.status, 200, `${route}: ${redact(body).slice(0, 300)}`)
  return JSON.parse(body)
}

function assertVisible(text, fixture) {
  for (const marker of fixture.visible) assert(text.includes(marker), `${fixture.name} lost ${marker}`)
  for (const marker of fixture.hidden || []) assert(!text.includes(marker), `${fixture.name} exposed ${marker}`)
}

const saved = new Map()
async function preview(session, id, fixture) {
  const { result } = await checked(session, 'local-preview', { id, template: 'onyx' })
  assertVisible(result.html, fixture)
}

async function saveAndPreview(session, title, text, fixture) {
  const { result } = await checked(session, 'action', { action: 'resume-import', title, text })
  const id = result.id
  assert(id, `${fixture.name} returned no saved resume ID`)
  assert((await checked(session, 'action', { action: 'resume-review', id, decision: 'approve' })).ok)
  await preview(session, id, fixture)
  saved.set(id, fixture)
}

try {
  await Promise.all([workspace, env.TMPDIR, home, env.APPDATA, env.LOCALAPPDATA].filter(Boolean).map((dir) => mkdir(dir, { recursive: true })))
  const version = runCli(['--version'])
  runCli([...profileArgs, '--from-default-profile', 'web', '--dump-config'])
  runCli(['plugin', ...profileArgs, 'add', '-w', archive])
  const manifestPath = 'profiles/release-smoke/node_modules/dsh-niuma-broker/package.json'
  const installed = JSON.parse(await readFile(join(home, manifestPath), 'utf8'))
  const packageJson = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
  assert.equal(installed.name, packageJson.name)
  assert.equal(installed.version, packageJson.version)
  console.log(`Installed ${installed.name}@${installed.version} via official DSH ${version} (${process.platform})`)

  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  const enabled = join(scratch, 'mock.yml')
  const patch = `- id: llm-pi-ai
  config:
    providers:
      qa-local:
        displayName: QA local mock
        apiKeyEnv: QA_STREAM_TEST_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:${mock.address().port}/v1
        models:
          - id: qa-stream
            contextWindow: 40000
            maxTokens: 4096
`
  await writeFile(enabled, patch)

  let session = await startHost(enabled)
  const unauthenticated = await request({ origin: session.origin }, 'state')
  assert([401, 403].includes(unauthenticated.status), `Unauthenticated state returned ${unauthenticated.status}`)
  await unauthenticated.body?.cancel()
  const models = await checked(session, 'models')
  assert(models.some((item) => item.provider === 'qa-local' && item.id === 'qa-stream'), 'Mock model is unavailable')
  await saveAndPreview(session, 'QA Markdown Resume', '# 测试候选人\n\n- candidate@example.com\n- GPU 调度', txt)
  assert.equal(requestedModelBodies.length, 0, 'Markdown import called the loopback model')

  await stopHost()
  session = await startHost(enabled)
  const state = await checked(session, 'state')
  for (const [id, fixture] of saved) {
    assert(state.resumes.some((resume) => resume.id === id), `${fixture.name} did not survive DSH restart`)
    await preview(session, id, fixture)
  }
  console.log(`Restarted official DSH Web and re-previewed all ${saved.size} approved resumes`)

  await stopHost()
  // Exercise real 0.1.3 -> candidate in-place upgrade in an isolated profile on all platforms
  const upgradeProfileArgs = ['--profile', 'upgrade-smoke']
  runCli([...upgradeProfileArgs, '--from-default-profile', 'web', '--dump-config'])
  runCli(['plugin', ...upgradeProfileArgs, 'add', '-w', 'dsh-niuma-broker@0.1.3'])
  const upgradePkgPath = join(home, 'profiles/upgrade-smoke/node_modules/dsh-niuma-broker/package.json')
  const beforeUpgradePkg = JSON.parse(await readFile(upgradePkgPath, 'utf8'))
  assert.equal(beforeUpgradePkg.version, '0.1.3')

  session = await startHost(enabled, upgradeProfileArgs)
  const upgradeGoal = 'Synthetic QA upgrade verification goal'
  assert((await checked(session, 'action', { action: 'configure', config: { goal: upgradeGoal } })).ok)
  const upImport = await checked(session, 'action', {
    action: 'resume-import',
    title: 'Upgrade Anchor',
    text: '# 测试候选人\n\n- candidate@example.com\n- GPU 调度',
  })
  const upResumeId = upImport.result.id
  assert(upResumeId, '0.1.3 pre-upgrade resume import failed')
  assert((await checked(session, 'action', { action: 'resume-review', id: upResumeId, decision: 'approve' })).ok)
  await stopHost()

  runCli(['plugin', ...upgradeProfileArgs, 'add', '-w', archive])
  const afterUpgradePkg = JSON.parse(await readFile(upgradePkgPath, 'utf8'))
  assert.equal(afterUpgradePkg.version, packageJson.version)

  session = await startHost(enabled, upgradeProfileArgs)
  const upgradedState = await checked(session, 'state')
  assert.equal(upgradedState.config.goal, upgradeGoal, 'Goal lost during 0.1.3 -> candidate upgrade')
  assert(upgradedState.resumes.some((resume) => resume.id === upResumeId), 'Approved resume lost during 0.1.3 -> candidate upgrade')
  await preview(session, upResumeId, txt)
  await saveAndPreview(session, 'Post-upgrade Markdown', '# 测试候选人\n\n- GPU 调度', txt)
  console.log(`In-place upgrade 0.1.3 -> ${installed.version} preserved resume, goal, preview, and fresh import`)
} finally {
  try {
    await stopHost()
  } finally {
    if (mock.listening) {
      mock.closeAllConnections()
      await new Promise((resolveClose) => mock.close(resolveClose))
    }
    await rm(scratch, { force: true, recursive: true, maxRetries: 5, retryDelay: 200 })
  }
}

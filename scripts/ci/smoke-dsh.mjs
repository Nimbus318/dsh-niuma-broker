import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { compareSemver } from '../../src/dsh-tools.mjs'
import { pkg } from './release-archive.mjs'

const [archivePath, runtimeDir] = process.argv.slice(2)
assert(archivePath && runtimeDir, 'Usage: node scripts/ci/smoke-dsh.mjs <package.tgz> <DSH runtime directory>')
const archive = resolve(archivePath)
const cli = resolve(runtimeDir, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const isWindows = process.platform === 'win32'
const scratch = await mkdtemp(join(tmpdir(), 'niuma-dsh-ci-'))
const home = join(scratch, 'home')
const workspace = join(scratch, 'empty-workspace')
const profileArgs = ['--profile', 'release-smoke']
const apiPath = '/api/career-agent/'
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|PNPM_HOME|COREPACK_HOME|LANG|LC_ALL|LOGNAME|SHELL|USER|CI)$/i.test(key),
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

async function addPlugin(args, version = pkg.version, reinstall = false) {
  const spec = version === pkg.version ? archive : `${pkg.name}@${version}`
  runCli(['plugin', ...args, 'add', spec, ...(reinstall ? ['--force'] : [])])
  const root = runCli(['plugin', ...args, 'root'])
  const installed = JSON.parse(await readFile(join(root, pkg.name, 'package.json'), 'utf8'))
  assert.equal(installed.name, pkg.name)
  assert.equal(installed.version, version)
}

async function requiredPrimitives() {
  const dir = new URL('../../client/', import.meta.url)
  const names = new Set()
  const imports = /^\s*import\s*\{([^}]*)\}\s*from\s*['"]@deepseek-ai\/dsh-client-ui-primitives['"]/gm
  for (const file of await readdir(dir)) {
    if (!file.endsWith('.jsx')) continue
    const source = await readFile(new URL(file, dir), 'utf8')
    for (const [, list] of source.matchAll(imports)) {
      for (const spec of list.split(',')) {
        const [name] = spec.trim().split(/\s+/)
        if (name) names.add(name)
      }
    }
  }
  assert(names.size, 'No DSH UI imports found in client/*.jsx')
  return names
}

async function verifyClient({ origin, cookie, html }) {
  const boot = html.match(/globalThis\["__DSH_BOOT__"\]\s*=\s*([^<]+)/)
  assert(boot, 'DSH Web did not advertise client modules')
  const { entries } = JSON.parse(boot[1])
  const clientUrl = id => entries.find(row => row.id === id)?.url
  async function script(src) {
    assert(src, 'Missing DSH client script URL')
    const url = new URL(src, origin)
    assert.equal(url.origin, origin)
    const response = await fetch(url, { headers: { cookie }, redirect: 'manual', signal: AbortSignal.timeout(10_000) })
    assert.equal(response.status, 200, src)
    assert.match(response.headers.get('content-type'), /javascript/i)
    return response.text()
  }

  const client = await script(clientUrl(pkg.name))
  assert(client.includes(`window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)}`), 'Wrong plugin client bundle')
  const primitives = clientUrl('@deepseek-ai/dsh-client-ui-primitives')
  let exported
  if (primitives) {
    const bundle = await script(primitives)
    exported = bundle.matchAll(/\bexports\.([\w$]+)\s*=/g)
  } else {
    // DSH 0.2 embeds the primitives namespace in the Web frontend's entry module.
    const frontend = await script(html.match(/<script type="module"[^>]*src="([^"]+)"/)?.[1])
    const id = frontend.match(/"@deepseek-ai\/dsh-client-ui-primitives":([\w$]+)/)?.[1]
    assert(id, 'DSH Web is missing the primitives namespace')
    const table = frontend.split(id + '=', 2)[1]?.match(/\{([^{}]+)\}/)?.[1]
    assert(table, 'Missing DSH Web primitives exports')
    exported = table.matchAll(/([\w$]+):/g)
  }
  const available = new Set(Array.from(exported, match => match[1]))
  const required = await requiredPrimitives()
  assert.deepEqual([...required.difference(available)], [], 'Missing DSH UI exports')
  console.log(`DSH Web served the plugin client (HTTP 200) and all ${required.size} required UI exports`)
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
      const html = await landing.text()
      assert.match(html, /<html/i, 'DSH Web returned no HTML')
      return { origin, cookie, html }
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
  return id
}

try {
  await Promise.all([workspace, env.TMPDIR, home, env.APPDATA, env.LOCALAPPDATA].filter(Boolean).map((dir) => mkdir(dir, { recursive: true })))
  const version = runCli(['--version'])
  runCli([...profileArgs, '--from-default-profile', 'web', '--dump-config'])
  await addPlugin(profileArgs)
  console.log(`Installed ${pkg.name}@${pkg.version} via official DSH ${version} (${process.platform})`)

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
  await verifyClient(session)
  const unauthenticated = await request({ origin: session.origin }, 'state')
  assert([401, 403].includes(unauthenticated.status), `Unauthenticated state returned ${unauthenticated.status}`)
  await unauthenticated.body?.cancel()
  const models = await checked(session, 'models')
  assert(models.some((item) => item.provider === 'qa-local' && item.id === 'qa-stream'), 'Mock model is unavailable')
  const markdown = '# 测试候选人\n\n- candidate@example.com\n- GPU 调度'
  const id = await saveAndPreview(session, 'QA Markdown Resume', markdown, txt)
  assert.equal(requestedModelBodies.length, 0, 'Markdown import called the loopback model')

  await stopHost()
  session = await startHost(enabled)
  const state = await checked(session, 'state')
  assert.equal(state.capabilities.cua.dshVersion, version, 'Detected DSH version differs from the running host')
  assert.equal(state.resumes.find(resume => resume.id === id)?.status, 'approved', 'Resume lost during restart')
  await preview(session, id, txt)
  console.log('Restarted official DSH Web and re-previewed the approved resume')

  await stopHost()
  // Published 0.1.3 requires DSH <0.3.0. Newer hosts reinstall the candidate in place.
  const fromVersion = compareSemver(version, '0.3.0') < 0 ? '0.1.3' : pkg.version
  const upgradeProfileArgs = ['--profile', 'upgrade-smoke']
  runCli([...upgradeProfileArgs, '--from-default-profile', 'web', '--dump-config'])
  await addPlugin(upgradeProfileArgs, fromVersion)

  session = await startHost(enabled, upgradeProfileArgs)
  const upgradeGoal = 'Synthetic QA upgrade verification goal'
  assert((await checked(session, 'action', { action: 'configure', config: { goal: upgradeGoal } })).ok)
  const upResumeId = await saveAndPreview(session, 'Upgrade Anchor', markdown, txt)
  await stopHost()

  await addPlugin(upgradeProfileArgs, pkg.version, fromVersion === pkg.version)

  session = await startHost(enabled, upgradeProfileArgs)
  const upgradedState = await checked(session, 'state')
  assert.equal(upgradedState.config.goal, upgradeGoal, 'Goal lost during plugin add')
  assert.equal(upgradedState.resumes.find(resume => resume.id === upResumeId)?.status, 'approved', 'Approved resume lost during plugin add')
  await preview(session, upResumeId, txt)
  await saveAndPreview(session, 'Post-upgrade Markdown', '# 测试候选人\n\n- GPU 调度', txt)
  console.log(`In-place ${fromVersion} -> ${pkg.version} preserved resume, goal, preview, and fresh import`)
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

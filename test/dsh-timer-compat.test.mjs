import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/host.mjs'
import { createFetchHarness } from './_fetch-harness.mjs'

test('DSH 0.4 background loop uses std:timer without reading an uninjected ctx property', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'niuma-std-timer-'))
  const harness = createFetchHarness()
  let disposeEffect
  let scheduled = null
  let timerDisposed = false
  let intervalReads = 0

  const timer = {
    interval(callback, intervalMs) {
      scheduled = { callback, intervalMs }
      return () => { timerDisposed = true }
    },
  }
  const ctx = {
    profileContext: { dir },
    connection: harness.connection,
    sessionQuery: {
      listSessions: async () => [],
      readTitleSnapshots: async () => [],
    },
    llm: { listProviders: () => [] },
    logger: { warn() {} },
    get(name) { return name === 'std:timer' ? timer : undefined },
    on() {},
    emit() {},
    provide() {},
    effect(fn) { disposeEffect = fn() },
  }
  // Cordis throws when an uninjected service is read by property, as it did for ctx.interval on DSH 0.4.
  Object.defineProperty(ctx, 'interval', {
    get() {
      intervalReads += 1
      throw new TypeError('cannot get uninjected service without inject')
    },
  })

  t.after(async () => {
    await disposeEffect?.()
    await rm(dir, { recursive: true, force: true })
  })
  await apply(ctx)

  assert.equal(intervalReads, 0)
  assert.equal(scheduled?.intervalMs, 5000)
  assert.equal(typeof scheduled?.callback, 'function')
  await disposeEffect()
  assert.equal(timerDisposed, true)
})

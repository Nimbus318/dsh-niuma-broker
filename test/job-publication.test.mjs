import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/host.mjs'
import { createFetchHarness } from './_fetch-harness.mjs'
import { normalizePublishedAt, postingPublication, publicationDateText } from '../src/job-publication.mjs'
import { collectOpportunities, canFetchOpportunityDetail } from '../src/opportunities.mjs'
import { mergeBoards } from '../src/host-watch.mjs'

test('publication normalization preserves source precision and rejects malformed dates and ambiguous times', () => {
  assert.equal(normalizePublishedAt('2026-12-02'), '2026-12-02')
  assert.equal(normalizePublishedAt(1797300000000), new Date(1797300000000).toISOString())
  assert.equal(normalizePublishedAt('1797300000000'), new Date(1797300000000).toISOString())
  for (const raw of [null, true, '', 0, -1, NaN, Infinity, {}, '2026-02-29', '2026-12-32', '2026-12-02 12:00', '2026-12-02T12:00:00', '2026-02-30T12:00:00Z']) assert.equal(normalizePublishedAt(raw), '', String(raw))
  assert.deepEqual(postingPublication('baidu', { publishDate: '2026-12-02' }), { publishedAt: '2026-12-02' })
  assert.deepEqual(postingPublication('feishu', { publish_time: 1797300000000 }), { publishedAt: new Date(1797300000000).toISOString() })
  assert.deepEqual(postingPublication('alibaba', { publishTime: 1797300000000 }), { publishedAt: new Date(1797300000000).toISOString() })
  assert.deepEqual(postingPublication('tencent', { LastUpdateTime: '2026-12-02', publishTime: 1797300000000 }), {})
})

test('publication display preserves date-only precision and formats timestamps in the display timezone', () => {
  assert.equal(publicationDateText('2026-12-02', { full: true, timeZone: 'America/Los_Angeles' }), '2026-12-02')
  assert.equal(publicationDateText('2026-12-08T17:00:00Z', { full: true, timeZone: 'Asia/Shanghai' }), '2026-12-09 01:00 (Asia/Shanghai)')
})

const sourceRows = [
  [{ provider: 'feishu', slug: 'bytedance' }, { id: '12345', title: '工程师', publish_time: 1797300000000, description: '原始 JD' }],
  [{ provider: 'alibaba', slug: 'aliyun' }, { id: '12345', name: '工程师', publishTime: 1797300000000, description: '原始 JD' }],
  [{ provider: 'baidu', slug: 'social' }, { postId: '12345', name: '工程师', publishDate: '2026-12-02', workContent: '原始 JD' }],
]
for (const [source, row] of sourceRows) {
  test(`${source.provider} retains official publication dates from the list without enabling detail fetching`, async () => {
    const fetchImpl = async url => {
      if (url.includes('csrf/token')) return Response.json({ code: 0, data: { token: 'test' } })
      if (url.includes('off-campus/position-list')) return new Response('<html></html>')
      if (url.includes('/search/job/posts')) return Response.json({ code: 0, data: { job_post_list: [row] } })
      if (url.includes('/position/search')) return Response.json({ content: { datas: [row] } })
      if (url.includes('getPostListNew')) return Response.json({ status: 'ok', data: { list: [row] } })
      throw new Error(`unexpected URL ${url}`)
    }
    const result = await collectOpportunities([source], { fetchImpl, keywords: ['工程师'] })
    assert.equal(result.results[0].status, 'ok')
    const job = result.opportunities[0]
    assert.deepEqual({ publishedAt: job.publishedAt }, postingPublication(source.provider, row))
    assert.equal(canFetchOpportunityDetail(job), false)
  })
}

test('patrol fills old publication metadata, preserves it on omission and accepts official repost dates', () => {
  const job = { id: 'baidu:social:12345', provider: 'baidu', sourceId: 'baidu:social', title: '工程师', jd: 'JD', firstSeenAt: '2026-11-01T00:00:00Z' }
  const control = { config: { boards: [], searchTerms: [] }, opportunities: [job], jobFeedback: {}, jobMatches: {}, receipts: [] }
  const merge = additions => mergeBoards(control, { opportunities: [{ ...job, firstSeenAt: '2026-12-15T00:00:00Z', ...additions }], results: [{ sourceId: job.sourceId, status: 'ok', count: 1 }] })
  merge({ publishedAt: '2026-12-02' })
  assert.equal(control.opportunities[0].publishedAt, '2026-12-02')
  assert.equal(control.opportunities[0].firstSeenAt, '2026-11-01T00:00:00Z')
  merge({})
  assert.equal(control.opportunities[0].publishedAt, '2026-12-02')
  merge({ publishedAt: 'invalid' })
  assert.equal(control.opportunities[0].publishedAt, '2026-12-02')
  merge({ publishedAt: '2026-12-14' })
  assert.equal(control.opportunities[0].publishedAt, '2026-12-14')
})

test('official list dates survive company preview, selected import and state readback without detail requests', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'niuma-publication-import-'))
  const harness = createFetchHarness()
  const originalFetch = globalThis.fetch
  let dispose
  const requests = []
  t.after(async () => {
    globalThis.fetch = originalFetch
    await dispose?.()
    await rm(dir, { recursive: true, force: true })
  })

  const posting = {
    postId: 'published-role-1',
    name: 'Platform Engineer',
    workPlace: 'Beijing',
    publishDate: '2026-12-02',
    workContent: 'Design Kubernetes scheduling, operate multi-tenant infrastructure, and improve GPU utilization.',
  }
  globalThis.fetch = async (input, options) => {
    const url = new URL(input)
    requests.push(url.pathname)
    assert.equal(url.origin, 'https://talent.baidu.com')
    assert.equal(url.pathname, '/httservice/getPostListNew')
    assert.equal(options.method, 'POST')
    return Response.json({ status: 'ok', data: { list: [posting, {
      ...posting, postId: 'undated-role-2', name: 'Systems Engineer', publishDate: '2026-02-31',
    }] } })
  }
  await apply({
    profileContext: { dir }, connection: harness.connection,
    get() {}, on() {}, emit() {}, provide() {}, effect(fn) { dispose = fn() },
  })
  const action = body => harness.call('POST', '/api/career-agent/action', body)
  const state = async () => (await harness.call('GET', '/api/career-agent/state')).data
  const preview = await action({
    action: 'company-search-jobs', company: 'Baidu', provider: 'baidu', slug: 'social', previewOnly: true,
  })
  assert.equal(preview.status, 200)
  const candidates = preview.data.result.candidates
  const dated = candidates.find(row => row.externalId === posting.postId)
  const undated = candidates.find(row => row.externalId === 'undated-role-2')
  assert.equal(dated.publishedAt, '2026-12-02')
  assert.equal(undated.publishedAt, undefined)
  assert.equal((await state()).opportunities.length, 0)

  const importJobs = jobs => action({ action: 'job-add', captureMode: 'company-preview', jobs })
  const imported = await importJobs([dated, { ...undated, publishedAt: '2026-02-31' }])
  assert.equal(imported.status, 200)
  assert.equal(imported.data.result.committedCount, 2)
  const saved = (await state()).opportunities
  assert.equal(saved.find(job => job.title === dated.title).publishedAt, '2026-12-02')
  const savedUndated = saved.find(job => job.title === undated.title)
  assert.equal(savedUndated.publishedAt, undefined)

  const refetchedJd = await action({ action: 'fetch-job-jd', id: savedUndated.id })
  assert.equal(refetchedJd.status, 200)
  assert.equal(refetchedJd.data.result.fetched, false)
  assert.deepEqual(requests, ['/httservice/getPostListNew'])

  const repeatedImport = await importJobs([{ ...dated, publishedAt: undefined }])
  assert.equal(repeatedImport.data.result.updatedCount, 1)
  assert.equal((await state()).opportunities.find(job => job.title === dated.title).publishedAt, '2026-12-02')
})

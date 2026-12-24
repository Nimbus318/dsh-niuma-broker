import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/host.mjs'
import { createFetchHarness } from './_fetch-harness.mjs'
import { normalizePublishedAt, postingPublication, publicationDateText, publicationGroupKey, publicationStamp, sortByPublicationDay } from '../src/job-publication.mjs'
import { collectOpportunities, canFetchOpportunityDetail } from '../src/opportunities.mjs'
import { mergeBoards } from '../src/host-watch.mjs'
import { resolveActiveTimeZone } from '../src/timezone.mjs'

test('publication normalization preserves source precision and rejects malformed dates and ambiguous times', () => {
  assert.equal(normalizePublishedAt('2026-12-02'), '2026-12-02')
  assert.equal(normalizePublishedAt(1797300000000), new Date(1797300000000).toISOString())
  assert.equal(normalizePublishedAt('1797300000000'), new Date(1797300000000).toISOString())
  assert.equal(normalizePublishedAt('2000-01-01'), '2000-01-01')
  assert.equal(normalizePublishedAt('2099-12-31'), '2099-12-31')
  assert.equal(normalizePublishedAt('2000-01-01T00:00:00Z'), '2000-01-01T00:00:00.000Z')
  assert.equal(normalizePublishedAt(1000000000000), '2001-09-09T01:46:40.000Z')
  for (const raw of [
    null, true, '', 0, -1, NaN, Infinity, {}, 999999999999, '999999999999', 1797300000000.5, Date.UTC(2100, 0, 1),
    '1999-12-31', '2100-01-01', '2026-02-29', '2026-12-32', '2026-12-02 12:00', '2026-12-02T12:00:00',
    '2026-02-30T12:00:00Z', '2000-01-01T00:00:00+01:00', '2099-12-31T23:00:00-01:00',
  ]) assert.equal(normalizePublishedAt(raw), '', String(raw))
})

test('only verified publication fields are eligible, with no fallback to other timestamps', () => {
  const instant = 1797300000000
  const day = '2026-12-02'
  assert.deepEqual(postingPublication('jd', { formatPublishTime: day, publishTime: instant }), { publishedAt: day })
  for (const [provider, row, slug] of [
    ['jd', { formatPublishTime: day, publishTime: instant }, 'campus'],
    ['jd', { publishTime: instant }, 'social'],
    ['jd', { formatPublishTime: 'invalid', publishTime: instant }, 'social'],
    ['greenhouse', { updated_at: day }],
    ['greenhouse', { first_published: '2026-02-30', updated_at: day }],
    ['ashby', { createdAt: instant, updatedAt: instant }],
    ['lever', { createdAt: instant }],
    ['bilibili', { pushTime: instant }],
    ['meituan', { refreshTime: instant, firstPostTime: instant }],
    ['tencent', { LastUpdateTime: day, publishTime: instant }],
    ['netease', { updateTime: instant }],
    ['mihoyo', { publishTime: instant, publishedAt: day }],
    ['moka', { publishDate: day, publishedAt: day }],
  ]) assert.deepEqual(postingPublication(provider, row, slug), {}, provider)
})

test('publication display preserves date-only precision and formats timestamps in the display timezone', () => {
  assert.equal(publicationDateText('2026-12-02', { full: true, timeZone: 'America/Los_Angeles' }), '2026-12-02')
  assert.equal(publicationDateText('2026-12-08T17:00:00Z', { full: true, timeZone: 'Asia/Shanghai' }), '2026-12-09 01:00 (Asia/Shanghai)')
  assert.equal(publicationDateText('2026-12-08T16:00:00Z', { full: true, timeZone: 'Asia/Shanghai' }), '2026-12-09 00:00 (Asia/Shanghai)')
  const instant = '2026-12-08T23:30:00Z'
  const local = publicationDateText(instant, { full: true, timeZone: resolveActiveTimeZone() })
  assert.equal(publicationDateText(instant, { full: true }), local)
  assert.equal(publicationDateText(instant, { full: true, timeZone: 'Invalid/Zone' }), local)
})

test('publication stamps localize the first week and highlight only days zero through three', () => {
  const options = { now: Date.UTC(2026, 11, 25, 12), timeZone: 'UTC' }
  for (const [exactDay, ageDays, zh, en, isFresh] of [
    ['2026-12-25', 0, '今天', 'today', true],
    ['2026-12-24', 1, '昨天', '1d ago', true],
    ['2026-12-23', 2, '2天前', '2d ago', true],
    ['2026-12-22', 3, '3天前', '3d ago', true],
    ['2026-12-21', 4, '4天前', '4d ago', false],
    ['2026-12-20', 5, '5天前', '5d ago', false],
    ['2026-12-19', 6, '6天前', '6d ago', false],
    ['2026-12-18', 7, '12/18', 'Dec 18', false],
    ['2026-01-03', 356, '01/03', 'Jan 3', false],
  ]) {
    assert.deepEqual(publicationStamp(exactDay, options), { label: zh, exactDay, ageDays, isFresh })
    assert.deepEqual(publicationStamp(exactDay, { ...options, locale: 'en-US' }), { label: en, exactDay, ageDays, isFresh })
  }
})

test('publication groups keep the first week separate across New Year and distinguish undated jobs', () => {
  const options = { now: Date.parse('2026-12-31T16:00:00Z'), timeZone: 'Asia/Shanghai' }
  for (const [value, expected] of [
    [options.now, { kind: 'today', day: '2027-01-01' }],
    ['2027-01-02', { kind: 'today', day: '2027-01-01' }],
    [options.now - 1, { kind: 'yesterday', day: '2026-12-31' }],
    ['2026-12-30', { kind: 'day', day: '2026-12-30', ageDays: 2 }],
    ['2026-12-26', { kind: 'day', day: '2026-12-26', ageDays: 6 }],
    ['2026-12-25', { kind: 'earlier', day: '' }],
    ['2026-01-01', { kind: 'earlier', day: '' }],
    ['2027-01-03', { kind: 'earlier', day: '' }],
    ['2026-02-30', { kind: 'undated', day: '' }],
    [undefined, { kind: 'undated', day: '' }],
  ]) assert.deepEqual(publicationGroupKey(value, options), expected, String(value))
})

test('publication groups use local calendar days across DST and preserve date-only values', () => {
  const now = Date.parse('2026-03-09T00:00:00-04:00')
  const instant = '2026-03-08T00:00:00-05:00'
  const eastern = { now, timeZone: 'America/New_York' }
  const pacific = { now, timeZone: 'America/Los_Angeles' }
  assert.deepEqual(publicationGroupKey(instant, eastern), { kind: 'yesterday', day: '2026-03-08' })
  assert.deepEqual(publicationGroupKey(instant, pacific), { kind: 'yesterday', day: '2026-03-07' })
  assert.deepEqual(publicationGroupKey('2026-03-08', pacific), { kind: 'today', day: '2026-03-08' })
})

test('stamps stay relative across New Year and clamp one-day-ahead date-only postings to today', () => {
  const now = Date.parse('2026-12-31T16:00:00Z')
  for (const [locale, todayLabel, yesterdayLabel, twoDaysLabel] of [
    ['zh', '今天', '昨天', '2天前'],
    ['en', 'today', '1d ago', '2d ago'],
  ]) {
    const options = { now, locale, timeZone: 'Asia/Shanghai' }
    assert.deepEqual(publicationStamp(now - 1, options), {
      label: yesterdayLabel, exactDay: '2026-12-31', ageDays: 1, isFresh: true,
    })
    assert.deepEqual(publicationStamp('2026-12-30', options), {
      label: twoDaysLabel, exactDay: '2026-12-30', ageDays: 2, isFresh: true,
    })
    assert.deepEqual(publicationStamp('2026-12-25', options), {
      label: '2026-12-25', exactDay: '2026-12-25', ageDays: 7, isFresh: false,
    })
    assert.deepEqual(publicationStamp('2027-01-02', options), {
      label: todayLabel, exactDay: '2027-01-02', ageDays: 0, isFresh: true,
    })
    assert.deepEqual(publicationStamp('2027-01-03', options), {
      label: '2027-01-03', exactDay: '2027-01-03', ageDays: -2, isFresh: false,
    })
  }
  const pacificNow = Date.parse('2026-12-25T18:00:00Z')
  const pacificToday = publicationDateText(pacificNow, { timeZone: 'America/Los_Angeles' })
  const rows = [
    { id: 'older', publishedAt: '2026-12-20' },
    { id: 'feishu-today', publishedAt: '2026-12-25T17:30:00Z' },
    { id: 'baidu-beijing-today', publishedAt: '2026-12-26' },
  ]
  assert.deepEqual(
    sortByPublicationDay(rows, { timeZone: 'America/Los_Angeles', today: pacificToday }).map(r => r.id),
    ['feishu-today', 'baidu-beijing-today', 'older'],
  )
  assert.deepEqual(
    publicationGroupKey('2026-12-26', { now: pacificToday, timeZone: 'America/Los_Angeles' }),
    { kind: 'today', day: '2026-12-25' },
  )
})

test('publication stamps use the display day for instants and preserve source dates across zones', () => {
  const now = new Date('2026-12-08T16:00:00Z')
  const instant = '2026-12-08T15:59:59Z'
  const shanghai = { now, timeZone: 'Asia/Shanghai' }
  const pacific = { now, timeZone: 'America/Los_Angeles' }
  assert.deepEqual(publicationStamp(instant, shanghai), {
    label: '昨天', exactDay: '2026-12-08', ageDays: 1, isFresh: true,
  })
  assert.deepEqual(publicationStamp(instant, pacific), {
    label: '今天', exactDay: '2026-12-08', ageDays: 0, isFresh: true,
  })
  assert.deepEqual(publicationStamp('2026-12-08', pacific), publicationStamp(instant, pacific))
  assert.deepEqual(publicationStamp('2026-12-08T16:00:00Z', shanghai), {
    label: '今天', exactDay: '2026-12-09', ageDays: 0, isFresh: true,
  })
  assert.deepEqual(publicationStamp(instant, { now, timeZone: 'Invalid/Zone' }),
    publicationStamp(instant, { now, timeZone: resolveActiveTimeZone() }))
})

test('publication age counts local days across both DST transitions', () => {
  const timeZone = 'America/New_York'
  const spring = publicationStamp('2026-03-08T00:00:00-05:00', { now: Date.parse('2026-03-09T00:00:00-04:00'), timeZone })
  assert.deepEqual(spring, { label: '昨天', exactDay: '2026-03-08', ageDays: 1, isFresh: true })
  const fall = publicationStamp('2026-11-01T00:00:00-04:00', { now: Date.parse('2026-11-01T23:59:00-05:00'), timeZone })
  assert.deepEqual(fall, { label: '今天', exactDay: '2026-11-01', ageDays: 0, isFresh: true })
})

test('the clock accepts epoch milliseconds before 13 digits and rejects invalid dates', () => {
  assert.deepEqual(publicationStamp('2000-02-29', { now: Date.UTC(2000, 2, 1), timeZone: 'UTC' }), {
    label: '昨天', exactDay: '2000-02-29', ageDays: 1, isFresh: true,
  })
  assert.equal(publicationStamp('2026-12-08', { now: new Date(NaN) }), null)
})

test('publication stamps skip invalid dates and share one timezone formatter for both instants', t => {
  const formatter = t.mock.method(Intl, 'DateTimeFormat')
  for (const value of [undefined, null, '', {}, '2026-02-30', '2026-12-02T12:00:00', NaN]) {
    assert.equal(publicationStamp(value), null)
  }
  assert.equal(formatter.mock.callCount(), 0)
  publicationStamp('2026-12-08T19:00:00Z', { now: Date.UTC(2026, 11, 9), timeZone: 'Asia/Shanghai' })
  assert.equal(formatter.mock.callCount(), 1)
})

test('newest first uses the displayed day and preserves input order within each day and the undated tail', () => {
  const rows = Object.freeze([
    { firstSeenAt: '2027-01-01T00:00:00Z' },
    { publishedAt: '2026-12-08' },
    { publishedAt: '2026-12-08T16:00:00Z' },
    { publishedAt: '2026-02-30', verifiedAt: '2028-01-01T00:00:00Z' },
    { publishedAt: '2026-12-09' },
    { publishedAt: '2026-12-09T15:59:59Z' },
    { publishedAt: '2026-12-10' },
    { verifiedAt: '2029-01-01T00:00:00Z' },
  ].map(Object.freeze))
  const sorted = sortByPublicationDay(rows, { timeZone: 'Asia/Shanghai' })
  assert.deepEqual(sorted.map(row => rows.indexOf(row)), [6, 2, 4, 5, 1, 0, 3, 7])
  const pacific = sortByPublicationDay(rows, { timeZone: 'America/Los_Angeles' })
  assert.deepEqual(pacific.map(row => rows.indexOf(row)), [6, 4, 5, 1, 2, 0, 3, 7])
  assert.deepEqual(sortByPublicationDay(), [])
})

test('publication sorting reuses one timezone formatter for instants and skips it for date-only rows', t => {
  const formatter = t.mock.method(Intl, 'DateTimeFormat')
  const rows = [{ publishedAt: '2026-12-08' }, {}, { publishedAt: 'invalid' }]
  sortByPublicationDay(rows)
  assert.equal(formatter.mock.callCount(), 0)
  sortByPublicationDay([...rows, { publishedAt: 1797300000000 }, { publishedAt: '2026-11-01T00:00:00Z' }], { timeZone: 'UTC' })
  assert.equal(formatter.mock.callCount(), 1)
})

const sourceRows = [
  [{ provider: 'feishu', slug: 'bytedance' }, { id: '12345', title: '工程师', publish_time: 1797300000000, description: '原始 JD' }, '2026-12-15T02:00:00.000Z'],
  [{ provider: 'alibaba', slug: 'aliyun' }, { id: '12345', name: '工程师', publishTime: 1797300000000, description: '原始 JD' }, '2026-12-15T02:00:00.000Z'],
  [{ provider: 'baidu', slug: 'social' }, { postId: '12345', name: '工程师', publishDate: '2026-12-02', workContent: '原始 JD' }, '2026-12-02'],
  ...['social', 'campus'].flatMap(slug => [
    [{ provider: 'xiaohongshu', slug }, { positionId: 12345, positionName: '工程师', jobProjectName: slug === 'campus' ? '校园招聘' : '社会招聘', publishTime: '2026-12-02' }, '2026-12-02'],
    [{ provider: 'trip', slug }, { jobId: '12345', fromId: 'MJ12345', jobTitle: '工程师', publishDate: '2026-12-02' }, '2026-12-02'],
    [{ provider: 'jd', slug }, { reqNumber: 'JD123', publishId: '12345', positionName: '工程师', formatPublishTime: '2026-12-02', publishTime: 1797300000000 }, slug === 'campus' ? undefined : '2026-12-02'],
  ]),
]
for (const [source, row, expected] of sourceRows) {
  test(`${source.provider} ${source.slug} maps only official list dates without enabling detail fetching`, async () => {
    const fetchImpl = async url => {
      if (url.includes('csrf/token')) return Response.json({ code: 0, data: { token: 'test' } })
      if (url.includes('off-campus/position-list')) return new Response('<html></html>')
      if (url.includes('/search/job/posts')) return Response.json({ code: 0, data: { job_post_list: [row] } })
      if (url.includes('/position/search')) return Response.json({ content: { datas: [row] } })
      if (url.includes('getPostListNew')) return Response.json({ status: 'ok', data: { list: [row] } })
      if (url.includes('pageQueryPosition')) return Response.json({ data: { list: [row] } })
      if (url.includes('getJobAd')) return Response.json({ retValue: { recruitJobAdList: [row] } })
      if (url.includes('zhaopin.jd.com')) return Response.json([row])
      if (url.includes('campus.jd.com')) return Response.json({ success: true, body: { items: [row] } })
      throw new Error(`unexpected URL ${url}`)
    }
    const result = await collectOpportunities([source], { fetchImpl, keywords: ['工程师'] })
    assert.equal(result.results[0].status, 'ok')
    const job = result.opportunities[0]
    assert.equal(job.publishedAt, expected)
    assert.equal(canFetchOpportunityDetail(job), false)
  })
}

for (const fallback of [false, true]) {
  test(`Greenhouse and Ashby use only publication dates available on ${fallback ? 'lightweight' : 'full'} lists`, async () => {
    const sources = ['greenhouse', 'ashby'].map(provider => ({ provider, slug: 'example', company: 'Example' }))
    const calls = []
    const fetchImpl = async url => {
      calls.push(url)
      if (fallback && (url.includes('content=true') || url.includes('api.ashbyhq.com'))) {
        return Response.json({}, { headers: { 'content-length': '9000000' } })
      }
      if (url.includes('boards-api.greenhouse.io')) return Response.json({ jobs: [{
        id: 12345, title: 'Engineer', first_published: '2026-12-02T13:00:00-08:00', updated_at: '2026-12-12T13:00:00Z',
      }] })
      if (url.includes('api.ashbyhq.com')) return Response.json({ jobs: [{
        jobUrl: 'https://jobs.ashbyhq.com/example/12345', isListed: true, title: 'Engineer', publishedAt: '2026-12-07T03:00:00Z',
      }] })
      if (url.includes('ApiJobBoardWithTeams')) return Response.json({ data: { jobBoard: { jobPostings: [{ id: '12345', title: 'Engineer' }] } } })
      throw new Error(`unexpected URL ${url}`)
    }
    const { opportunities } = await collectOpportunities(sources, { fetchImpl })
    assert.equal(calls.length, fallback ? 4 : 2)
    assert.deepEqual(opportunities.map(job => [job.provider, job.publishedAt]), [
      ['greenhouse', '2026-12-02T21:00:00.000Z'],
      ['ashby', fallback ? undefined : '2026-12-07T03:00:00.000Z'],
    ])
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

import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizePublishedAt, postingPublication, publicationDateText, matchesPublicationFilter, PUBLICATION_FILTERS } from '../src/job-publication.mjs'
import { collectOpportunities, fetchOpportunityDetail } from '../src/opportunities.mjs'
import { mergeBoards } from '../src/host-watch.mjs'

const options = { now: Date.parse('2026-12-15T12:00:00Z'), timeZone: 'Asia/Shanghai' }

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

test('publication calendar windows include today, respect display timezone and include unknown dates only with any time', () => {
  const matches = (publishedAt, filter, opts = options) => matchesPublicationFilter({ publishedAt, firstSeenAt: '2026-12-15' }, filter, opts)
  for (const day of ['2026-12-15', '2026-12-09']) assert.equal(matches(day, 'week'), true)
  assert.equal(matches('2026-12-08', 'week'), false)
  assert.equal(matches('2026-11-16', 'month'), true)
  assert.equal(matches('2026-11-15', 'month'), false)
  assert.equal(matches('2026-11-15', 'older'), true)
  assert.equal(matches('2026-11-16', 'older'), false)
  assert.equal(matches('2026-12-16', 'week'), false)
  assert.equal(matches('2026-12-16', 'older'), false)
  for (const filter of ['week', 'month', 'older']) assert.equal(matches(undefined, filter), false)
  assert.deepEqual(PUBLICATION_FILTERS, ['all', 'week', 'month', 'older'])
  assert.equal(matches('invalid', 'all'), true)
  assert.equal(matches(undefined, 'all'), true)
  assert.equal(matches('2026-12-08T17:00:00Z', 'week'), true)
  assert.equal(matches('2026-12-08T17:00:00Z', 'week', { ...options, timeZone: 'UTC' }), false)
  assert.equal(publicationDateText('2026-12-02', { full: true, timeZone: 'America/Los_Angeles' }), '2026-12-02')
  assert.equal(publicationDateText('2026-12-08T17:00:00Z', { full: true, timeZone: 'Asia/Shanghai' }), '2026-12-09 01:00 (Asia/Shanghai)')
  assert.equal(matches('2026-03-02', 'week', { now: Date.parse('2026-03-08T16:00:00Z'), timeZone: 'America/New_York' }), true, 'DST keeps seven calendar days')
})

const sourceRows = [
  [{ provider: 'feishu', slug: 'bytedance' }, { id: '12345', title: '工程师', publish_time: 1797300000000, description: '原始 JD' }],
  [{ provider: 'alibaba', slug: 'aliyun' }, { id: '12345', name: '工程师', publishTime: 1797300000000, description: '原始 JD' }],
  [{ provider: 'baidu', slug: 'social' }, { postId: '12345', name: '工程师', publishDate: '2026-12-02', workContent: '原始 JD' }],
]
for (const [source, row] of sourceRows) {
  test(`${source.provider} retains official publication dates in list and matching detail responses`, async () => {
    const fetchImpl = async (url, options) => {
      if (url.includes('csrf/token')) return Response.json({ code: 0, data: { token: 'test' } })
      if (url.includes('off-campus/position-list')) return new Response('<html></html>')
      if (url.includes('/search/job/posts')) return Response.json({ code: 0, data: { job_post_list: [row] } })
      if (url.includes('/position/search')) return Response.json({ content: { datas: [row] } })
      if (url.includes('getPostListNew')) return Response.json({ status: 'ok', data: { list: [row] } })
      if (url.includes('/job/posts/')) return Response.json({ code: 0, data: { job_post_detail: row } })
      if (url.includes('/position/detail')) return Response.json({ success: true, content: row })
      if (url.includes('getPostDetail')) {
        assert.equal(options.headers.Referer, 'https://talent.baidu.com/jobs/social-list')
        assert.equal(options.headers['User-Agent'], 'Mozilla/5.0')
        return Response.json({ status: 'ok', data: row })
      }
      throw new Error(`unexpected URL ${url}`)
    }
    const result = await collectOpportunities([source], { fetchImpl, keywords: ['工程师'] })
    assert.equal(result.results[0].status, 'ok')
    const job = result.opportunities[0]
    assert.deepEqual({ publishedAt: job.publishedAt }, postingPublication(source.provider, row))
    const detail = await fetchOpportunityDetail(job, { fetchImpl })
    assert.equal(detail.publishedAt, job.publishedAt)
    assert.ok(detail.jd.includes('原始 JD'))
    const mismatched = await fetchOpportunityDetail({ ...job, externalId: '99999' }, { fetchImpl })
    assert.deepEqual(mismatched, { jd: '' })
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

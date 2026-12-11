import test from 'node:test';
import assert from 'node:assert/strict';
import { findCompanyBoard } from '../src/company-boards.mjs';
import {
  intakeSearchSources,
  matchesJobFilter,
  migrateBoardsToHiringScope,
  needsChannelDisambiguation,
  pickChannelForScope,
  planJobSources,
  reconcileJobSources,
  resolveDefaultHiringScope,
  selectActiveJobOpportunities,
  selectFilteredTriageJobs,
  selectGoalLocationJobs,
} from '../src/job-view-scope.mjs';
import { proposeIntake } from '../src/intake.mjs';
import { applyIntentPatch } from '../src/search-intent.mjs';
import { collectOpportunities } from '../src/opportunities.mjs';

const campus = findCompanyBoard('tencent','campus');
const social = findCompanyBoard('tencent','social');
const other = findCompanyBoard('baidu','social');
const [c,s,b] = [campus,social,other].map(x => x.provider + ':' + x.slug);
const jobs = [{ id:'old-applied', sourceId:s, company:'腾讯', receiptCount:1 }, {id:'new-grad', sourceId:c, company:'腾讯'}, {id:'other',sourceId:b,company:'百度'},{id:'manual',company:'腾讯'}];

test('Jobs location scope excludes unwanted cities and retains a valid option in multi-city roles', () => {
  // These locations mirror the goal editor and cards in the reported regression.
  const pool = [
    { id: 'sh', location: '上海' },
    { id: 'sz', location: '深圳' },
    { id: 'bj', location: '北京' },
    { id: 'hz', location: '杭州' },
    { id: 'bj-hz', location: '北京 / 杭州' },
    { id: 'sh-bj', location: '上海 / 北京' },
    { id: 'remote', location: '远程' },
    { id: 'unknown', location: '' },
  ];
  const intent = { includeCities: ['上海'], excludeCities: ['杭州', '北京', '深圳'], remotePolicy: 'allowed' };
  const result = selectGoalLocationJobs(pool, { intent });
  assert.equal(result.hasLocationFilter, true);
  assert.deepEqual(result.jobs.map(job => job.id), ['sh', 'sh-bj', 'remote']);
  assert.deepEqual(selectGoalLocationJobs(pool, {}).jobs, pool);
  assert.deepEqual(
    selectGoalLocationJobs(pool, { intent: { excludeCities: ['北京'] } }).jobs.map(job => job.id),
    ['sh', 'sz', 'hz', 'bj-hz', 'sh-bj', 'remote', 'unknown'],
  );
});

test('explicit Market Insights IDs keep off-target discovery roles visible without restoring unrelated roles', () => {
  // The insight drill-down must recover its requested role after the saved city goal filters discovery.
  const pool = [
    { id: 'target', location: '上海', stage: 'discovered' },
    { id: 'insight', location: '北京', stage: 'discovered' },
    { id: 'other', location: '深圳', stage: 'discovered', jobNote: 'Investigate later' },
    { id: 'dismissed', location: '北京', stage: 'discovered', feedback: { status: 'dismissed' } },
  ];
  const goalMatchedIds = new Set(selectGoalLocationJobs(pool, { intent: { includeCities: ['上海'], excludeCities: ['北京', '深圳'] } }).jobs.map(job => job.id));
  assert.deepEqual(selectActiveJobOpportunities(pool, { goalMatchedIds }).map(job => job.id), ['target']);
  assert.deepEqual(
    selectActiveJobOpportunities(pool, { goalMatchedIds, aiOrderMap: new Map([['insight', 0], ['dismissed', 1]]) }).map(job => job.id),
    ['target', 'insight'],
  );
});

test('Pinned tab batch evaluation includes saved off-target roles while All remains city scoped', () => {
  // Evaluation still excludes completed, closed, and dismissed cards within the selected tab.
  const pool = [
    { id: 'target', location: '上海' },
    { id: 'saved-off-target', location: '北京', feedback: { status: 'pinned' } },
    { id: 'saved-complete', location: '北京', feedback: { status: 'pinned' }, complete: true },
    { id: 'saved-closed', location: '北京', feedback: { status: 'pinned' }, closedAt: '2026-12-01' },
    { id: 'dismissed', location: '北京', feedback: { status: 'dismissed' } },
  ];
  const options = { goalMatchedIds: new Set(['target']), isCompleteRubricCard: job => job.complete === true };
  assert.deepEqual(selectFilteredTriageJobs(pool, { ...options, viewMode: 'all' }).map(job => job.id), ['target']);
  assert.deepEqual(
    selectFilteredTriageJobs(pool.filter(job => job.feedback?.status === 'pinned'), { ...options, viewMode: 'pinned' }).map(job => job.id),
    ['saved-off-target'],
  );
});

test('location fit keeps global remote options while excluding hybrid modifiers and parenthesized remote qualifiers', () => {
  const remoteAlt = [
    { id: 'paris-remote', location: 'Paris / Remote Worldwide' },
    { id: 'paris-only', location: 'Paris' },
    { id: 'london-hybrid', location: 'London / Hybrid (weekly presence within the office)' },
  ];
  assert.deepEqual(
    selectGoalLocationJobs(remoteAlt, {
      intent: { includeCities: ['上海'], excludeCities: ['巴黎'], remotePolicy: 'allowed' },
    }).jobs.map(job => job.id),
    ['paris-remote'],
  );
  assert.deepEqual(
    selectGoalLocationJobs(remoteAlt, {
      intent: { includeCities: [], excludeCities: ['伦敦'], remotePolicy: 'unset' },
      locale: 'en',
    }).jobs.map(job => job.id),
    ['paris-remote', 'paris-only'],
  );
  assert.deepEqual(
    selectGoalLocationJobs([
      { id: 'ningbo-remote-bound', location: '宁波 / 远程（限宁波）' },
      { id: 'paris-remote', location: 'Paris / Remote Worldwide' },
    ], {
      intent: { includeCities: [], excludeCities: ['宁波'], remotePolicy: 'only' },
    }).jobs.map(job => job.id),
    ['paris-remote'],
  );

  const qualifierCases = [
    { id: 'remote-us-ca', location: 'Fully remote (US or Canada)' },
    { id: 'portland-or-remote', location: 'Portland, OR (Remote)' },
    { id: 'sf-ca-remote', location: 'San Francisco, California, United States or Remote' },
  ];
  assert.deepEqual(
    selectGoalLocationJobs(qualifierCases, {
      intent: { includeCities: [], excludeCities: ['旧金山'], remotePolicy: 'excluded' },
      locale: 'en',
    }).jobs.map(job => job.id),
    [],
  );

  assert.deepEqual(
    selectGoalLocationJobs([{ id: 'sg-sub', location: 'Singapore - Central or East' }], {
      intent: { includeCities: [], excludeCities: ['新加坡'], remotePolicy: 'unset' },
      locale: 'en',
    }).jobs.map(job => job.id),
    [],
  );
});

test('collectOpportunities preserves Ashby and Lever workplaceType so regional remote jobs honor remotePolicy', async () => {
  const fetchImpl = async url => {
    const u = String(url);
    if (u.includes('api.ashbyhq.com/posting-api/job-board/linear')) {
      return Response.json({
        jobs: [{
          isListed: true,
          jobUrl: 'https://jobs.ashbyhq.com/linear/c97e034e-19a8-4ec7-89a5-c81987451da8',
          title: 'Creative Producer',
          location: 'Europe',
          workplaceType: 'Remote',
          descriptionPlain: 'Produce product films across Europe.',
        }],
      });
    }
    throw new Error(`Unexpected url: ${u}`);
  };
  const { opportunities } = await collectOpportunities(
    [{ provider: 'ashby', slug: 'linear', company: 'Linear' }],
    { fetchImpl },
  );
  assert.equal(opportunities.length, 1);
  assert.equal(opportunities[0].workMode, 'remote');
  assert.deepEqual(
    selectGoalLocationJobs(opportunities, {
      intent: { includeCities: [], excludeCities: [], remotePolicy: 'only' },
      locale: 'en',
    }).jobs.map(job => job.id),
    [opportunities[0].id],
  );
  assert.deepEqual(
    selectGoalLocationJobs(opportunities, {
      intent: { includeCities: [], excludeCities: [], remotePolicy: 'excluded' },
      locale: 'en',
    }).jobs.map(job => job.id),
    [],
  );
});

test('applyIntentPatch keeps explicit remotePolicy while still promoting remote aliases when unset', () => {
  const next = applyIntentPatch(
    { includeCities: [], excludeCities: [], remotePolicy: 'only' },
    {
      targetCities: ['远程'],
      intent: { includeCities: [], excludeCities: [], remotePolicy: 'excluded' },
    },
  );
  assert.deepEqual(next.includeCities, []);
  assert.equal(next.remotePolicy, 'excluded');

  const promoted = applyIntentPatch(
    { includeCities: [], excludeCities: [], remotePolicy: 'unset' },
    {
      targetCities: ['居家办公'],
      intent: { includeCities: ['居家办公'], excludeCities: [], remotePolicy: 'unset' },
    },
  );
  assert.deepEqual(promoted.includeCities, []);
  assert.equal(promoted.remotePolicy, 'allowed');
});

test('confirmed hiring plan and a source chip show only the requested board while all jobs and company-level analytics remain accessible', () => {
  const ids = planJobSources({ hiringTargets:[campus.hiringGroup], boards:[campus,other] });
  assert.deepEqual(ids,[c]);
  assert.deepEqual(jobs.filter(job=>matchesJobFilter(job,{sourceIds:ids})).map(job=>job.id),['new-grad']);
  assert.deepEqual(jobs.filter(job=>matchesJobFilter(job,{company:'腾讯'})).map(job=>job.id),['old-applied','new-grad','manual']);
  assert.equal(matchesJobFilter({company:'腾讯音乐'},{company:'腾讯'}),false);
  assert.equal(jobs.filter(job=>matchesJobFilter(job,null)).length,4);
});

test('changing an active subscription follows its replacement without touching unrelated views', () => {
  assert.deepEqual(reconcileJobSources([s],[campus,other]),[c]);
  assert.deepEqual(reconcileJobSources([s,b],[campus,other]),[c,b]);
  assert.deepEqual(reconcileJobSources([b],[campus,other]),[b]);
  assert.deepEqual(reconcileJobSources([s],[other]),[]);
});

test('current search, a named mixed-language query, and explicit history have independent scopes', () => {
  const boards=[campus,other];
  assert.deepEqual([...intakeSearchSources('看看匹配岗位',boards,[c])],[c]);
  assert.deepEqual([...intakeSearchSources('之前做开发，想找腾讯校招岗位',boards)],[c]);
  assert.deepEqual([...intakeSearchSources('Show me Tencent campus jobs and Baidu experienced jobs',boards)],[c,b]);
  assert.deepEqual([...intakeSearchSources('找腾讯社招岗位',boards)],[]);
  assert.equal(intakeSearchSources('我以前投过的腾讯社招有哪些？',boards,[c]),null);
  assert.equal(intakeSearchSources('Which jobs have I already applied to?',boards,[c]),null);
});

test('resolveDefaultHiringScope infers experienced or campus track from explicit config, goal text, or subscribed boards', () => {
  assert.equal(resolveDefaultHiringScope({ hiringScope: 'campus', boards: [social] }), 'campus');
  assert.equal(resolveDefaultHiringScope({ hiringScope: 'all', boards: [social] }), 'experienced');
  assert.equal(resolveDefaultHiringScope({ hiringScope: 'all', boards: [campus] }), 'campus');
  assert.equal(resolveDefaultHiringScope({ goal: '上海 2026 校招 AI Infra' }), 'campus');
  assert.equal(resolveDefaultHiringScope({ goal: '上海社招后端', boards: [campus] }), 'experienced');
  assert.equal(resolveDefaultHiringScope({ boards: [campus] }), 'campus');
  assert.equal(resolveDefaultHiringScope({ boards: [social, other] }), 'experienced');
  assert.equal(resolveDefaultHiringScope({ boards: [social, campus] }), 'experienced');
  assert.equal(resolveDefaultHiringScope({}), 'experienced');
});

test('needsChannelDisambiguation hides redundant channel tags and surfaces only genuine conflicts or exceptions', () => {
  const bytedanceExp = findCompanyBoard('feishu', 'bytedance');
  const openaiAll = findCompanyBoard('ashby', 'openai');
  // Standard experienced user with all experienced boards: zero clutter.
  assert.equal(needsChannelDisambiguation(social, { userScope: 'experienced', boards: [social, other, bytedanceExp] }), false);
  assert.equal(needsChannelDisambiguation(openaiAll, { userScope: 'experienced', boards: [social, openaiAll] }), false);
  // Experienced user with an exception campus board/job: disambiguate ONLY the campus one.
  assert.equal(needsChannelDisambiguation(campus, { userScope: 'experienced', boards: [campus, other] }), true);
  assert.equal(needsChannelDisambiguation(other, { userScope: 'experienced', boards: [campus, other] }), false);
  // Same company subscribed on both channels: disambiguate both Tencent chips, leave Baidu clean.
  assert.equal(needsChannelDisambiguation(social, { userScope: 'experienced', boards: [social, campus, other] }), true);
  assert.equal(needsChannelDisambiguation(campus, { userScope: 'experienced', boards: [social, campus, other] }), true);
  assert.equal(needsChannelDisambiguation(other, { userScope: 'experienced', boards: [social, campus, other] }), false);
  // Campus user with all campus boards: zero clutter; historical experienced job gets disambiguated.
  assert.equal(needsChannelDisambiguation(campus, { userScope: 'campus', boards: [campus] }), false);
  assert.equal(needsChannelDisambiguation(social, { userScope: 'campus', boards: [campus] }), true);
});

test('pickChannelForScope and migrateBoardsToHiringScope switch subscribed companies cleanly', () => {
  const anthropic = findCompanyBoard('greenhouse', 'anthropic');
  assert.equal(pickChannelForScope(social, 'campus')?.slug, 'campus');
  assert.equal(pickChannelForScope(campus, 'experienced')?.slug, 'social');
  assert.equal(pickChannelForScope(anthropic, 'campus'), null);

  const migrated = migrateBoardsToHiringScope([social, other, anthropic], 'campus');
  assert.equal(migrated.migratedCount, 2);
  assert.deepEqual(migrated.nextBoards.map(b => `${b.provider}:${b.slug}`), ['tencent:campus', 'baidu:campus', 'greenhouse:anthropic']);
  assert.deepEqual(migrated.unavailable.map(u => u.company), ['Anthropic']);
});

test('proposeIntake honors configured hiringScope by default while letting explicit user requests override it', async () => {
  const llm = {
    listProviders: () => [{ id: 'fixture' }],
    async *stream() {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: JSON.stringify({ kind: 'search', summary: '订阅招聘板', data: { goal: 'AI 工程师', searchTerms: ['AI'] } }) } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const campusDefault = await proposeIntake({
    text: '帮我订阅腾讯和百度的研发岗位',
    context: { hiringScope: 'campus' },
    llm,
    config: { model: 'fixture:test', sendToModel: true },
  });
  assert.deepEqual(campusDefault.data.boards.map(b => `${b.provider}:${b.slug}`), ['tencent:campus', 'baidu:campus']);

  const explicitOverride = await proposeIntake({
    text: '查一下腾讯的社招岗位',
    context: { hiringScope: 'campus' },
    llm,
    config: { model: 'fixture:test', sendToModel: true },
  });
  assert.deepEqual(explicitOverride.data.boards.map(b => `${b.provider}:${b.slug}`), ['tencent:social']);
});

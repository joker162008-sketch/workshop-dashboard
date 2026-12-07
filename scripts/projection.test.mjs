import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProjection, loadCluster, loadPortal, parseLedger, parseQueueFile, projectionChanged, run, serialize,
} from './projection.mjs';

const NOW = new Date('2026-12-07T04:00:00Z');
const TOKEN = 'super-secret-token-value';

const QUEUE = `executor: r740
status: claimed
taskbook: handoffs/r740-sz-seg14-concat-2026-12-05.md
claimed_at: 2026-12-07 09:00
`;

test('源都缺失时不产出投影', () => {
  assert.equal(buildProjection({ now: NOW, queue: null, commits: null, portal: null, ledger: '' }), null);
});

test('队列文件映射 r740→grok，缺字段的单丢掉', () => {
  const parsed = parseQueueFile('Q-001-sz-seg1-4-concat.md', `executor: r740
status: done
taskbook: handoffs/r740-sz-seg14-concat-2026-12-05.md
result: handoffs/results-sz-seg1-4-concat-2026-12-05/
done_at: 2026-12-06 07:11
`);
  assert.equal(parsed.agent, 'grok');
  assert.equal(parsed.status, 'done');
  assert.equal(parsed.doneAt, '2026-12-06T07:11:00+08:00');
  assert.equal(parseQueueFile('README.md', 'executor: r740\nstatus: done\n'), null);
  assert.equal(parseQueueFile('Q-002-no-status.md', 'executor: devin\n'), null);
  assert.equal(parseQueueFile('Q-003-codex.md', 'executor: codex\nstatus: claimed\n'), null);
});

test('门户缺失时省略计数、审批和输入，队列仍可写', () => {
  const out = buildProjection({
    now: NOW,
    queue: [{ name: 'Q-001-demo.md', text: QUEUE }],
    commits: [],
    portal: null,
    ledger: '# 台账\n| 《坐井观天》 | ✅ 已完成 |\n',
  });
  assert.equal(out.counts, undefined);
  assert.equal(out.approvals, undefined);
  assert.equal(out.inputs, undefined);
  assert.equal(out.weeklyReport, undefined);
  assert.equal(out.agents.length, 1);
  assert.equal(out.agents[0].id, 'grok');
  assert.equal(out.agents[0].status, 'running');
  assert.equal(out.agents.some((agent) => ['serena', 'modal', 'codex', 'portal'].includes(agent.id)), false);
  assert.equal('northStarUsed' in (out.counts || {}), false);
  assert.deepEqual(out.events, []);
  assert.deepEqual(out.log, []);
  assert.deepEqual(out.calendar, [{ date: '2026-12-07', mark: 'active' }]);
});

test('门户读到空列表时计数是 0，不是省略', () => {
  const out = buildProjection({
    now: NOW,
    queue: null,
    commits: null,
    portal: { tasks: [], detailsComplete: true },
    ledger: '',
  });
  assert.deepEqual(out.counts, { inProduction: 0, awaitingFirstReview: 0, awaitingFinalReview: 0 });
  assert.equal(out.counts.northStarUsed, undefined);
  assert.equal(out.approvals.userFirst.count, 0);
  assert.equal(out.approvals.yibaoFinal.count, 0);
  assert.deepEqual(out.inputs.map((item) => item.id), ['portal-orders', 'yibao-uploads']);
  assert.equal(out.inputs[0].count, 0);
  assert.equal(out.inputs[1].count, 0);
  assert.equal(out.inputs.some((item) => item.id === 'radar'), false);
});

test('门户摘要能填在产、初审、终审和上传数', () => {
  const out = buildProjection({
    now: NOW,
    queue: null,
    commits: null,
    portal: {
      detailsComplete: true,
      tasks: [
        { id: 'a', topic: '三字经', status: '待初审', created_at: '2026-12-07T01:00:00Z', updated_at: '2026-12-07T02:00:00Z', status_log: [{ status: '待初审', at: '2026-12-07T01:30:00Z' }] },
        { id: 'b', topic: '样片', status: '生产中', created_at: '2026-12-06T01:00:00Z', media: { items: [{ id: '1' }, { id: '2' }] } },
        { id: 'c', topic: '吉羊', status: '待终审', created_at: '2026-12-05T01:00:00Z', updated_at: '2026-12-06T08:00:00Z', status_log: [{ status: '待终审', at: '2026-12-06T08:00:00Z' }] },
        { id: 'd', topic: '已交付', status: '已完成', created_at: '2026-12-01T01:00:00Z' },
      ],
    },
    ledger: '',
  });
  assert.equal(out.counts.inProduction, 1);
  assert.equal(out.counts.awaitingFirstReview, 1);
  assert.equal(out.counts.awaitingFinalReview, 1);
  assert.equal(out.inputs.find((item) => item.id === 'portal-orders').count, 1);
  assert.equal(out.inputs.find((item) => item.id === 'portal-orders').hint, '三字经');
  assert.equal(out.inputs.find((item) => item.id === 'yibao-uploads').count, 2);
  assert.equal(out.approvals.userFirst.waitingOn, '用户');
  assert.equal(out.approvals.userFirst.waitingSince, '2026-12-07T01:30:00Z');
  assert.equal(out.approvals.yibaoFinal.waitingOn, '怡宝');
  assert.equal(out.approvals.yibaoFinal.title, '吉羊');
  assert.equal(out.log[0].kind, 'portal');
  assert.match(out.log[0].text, /待终审|待初审/);
});

test('详情没齐时不写上传数', () => {
  const out = buildProjection({
    now: NOW,
    queue: null,
    commits: null,
    portal: { detailsComplete: false, tasks: [{ id: 'a', topic: '三字经', status: '待初审', created_at: '2026-12-07T01:00:00Z', media: { items: [{ id: '1' }] } }] },
    ledger: '',
  });
  assert.equal(out.inputs.some((item) => item.id === 'yibao-uploads'), false);
  assert.equal(out.log, undefined);
  assert.equal(out.counts.awaitingFirstReview, 1);
});

test('提交触及 results 或队列改为 done 时记回交', () => {
  const out = buildProjection({
    now: NOW,
    queue: [],
    commits: [
      {
        sha: 'abcdef1234567890',
        message: '合入样片报告\n\n正文',
        date: '2026-12-07T02:00:00Z',
        files: [{ filename: 'handoffs/results-sz-seg1-4-concat-2026-12-05/report.md', patch: '' }],
      },
      {
        sha: '1234567890abcdef',
        message: '队列收口',
        date: '2026-12-07T03:00:00Z',
        files: [{ filename: 'queue/Q-001-sz-seg1-4-concat.md', patch: '@@\n-status: claimed\n+status: done\n' }],
      },
    ],
    portal: null,
    ledger: '',
  });
  assert.equal(out.log.filter((line) => line.kind === 'handoff').length, 2);
  assert.equal(out.log.filter((line) => line.kind === 'commit').length, 2);
  assert.equal(out.calendar.some((day) => day.date === '2026-12-07' && day.mark === 'done'), true);
});

test('台账没有机器可读周报块时不填 weeklyReport', () => {
  assert.equal(parseLedger('# 台账\n已完成 3 件\n一次通过率 50%\n'), null);
  assert.deepEqual(parseLedger('<!-- projection-weekly\neffectiveDeliveries: 2\nfirstPassRate: 1\nweekId: 2026-W50\n-->'), {
    effectiveDeliveries: 2, firstPassRate: 1, weekId: '2026-W50',
  });
  assert.equal(parseLedger('<!-- projection-weekly\neffectiveDeliveries: 很多\n-->'), null);
});

test('内容没变就不重写，生成时间不参与比较', () => {
  const first = buildProjection({ now: NOW, queue: [], commits: [], portal: null, ledger: '' });
  const later = buildProjection({ now: new Date('2026-12-07T05:00:00Z'), queue: [], commits: [], portal: null, ledger: '' });
  assert.equal(projectionChanged(serialize(first), later), false);
  later.coordinator = { status: 'running', line: '在办 handoffs/x.md' };
  assert.equal(projectionChanged(serialize(first), later), true);
  assert.equal(projectionChanged('', first), true);
});

test('门户 401 时省略门户字段，日志不含令牌', async () => {
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push(String(url), JSON.stringify(options.headers));
    return { ok: false, status: 401, json: async () => ({ error: TOKEN }) };
  };
  const loaded = await loadPortal(fetchImpl, TOKEN);
  assert.equal(loaded.ok, false);
  assert.equal(JSON.stringify(loaded).includes(TOKEN), false);
  const out = buildProjection({ now: NOW, queue: null, commits: null, portal: null, ledger: '' });
  assert.equal(out, null);
  assert.equal(seen[0].includes(TOKEN), false);
  assert.match(seen[1], /Bearer super-secret-token-value/);
});

test('两个 secret 都缺时不写文件', async () => {
  let wrote = false;
  const result = await run({}, {
    fetch: async () => { throw new Error(`leaked ${TOKEN}`); },
    file: '/tmp/should-not-exist.json',
    readFile: async () => '',
    writeFile: async () => { wrote = true; },
    log: () => {},
  });
  assert.equal(result.reason, 'no-secrets');
  assert.equal(wrote, false);
});

test('数据源失败时不写文件，日志不含令牌', async () => {
  const logs = [];
  const result = await run({ AI_CLUSTER_READ_TOKEN: TOKEN, GONGFANG_REVIEW_ADMIN_TOKEN: TOKEN }, {
    fetch: async () => { throw new Error(`boom ${TOKEN}`); },
    file: '/tmp/projection.json',
    readFile: async () => { throw new Error('missing'); },
    writeFile: async () => { throw new Error('should not write'); },
    log: (line) => logs.push(line),
    now: () => NOW,
  });
  assert.equal(result.wrote, false);
  assert.equal(result.reason, 'sources-failed');
  assert.equal(logs.join('\n').includes(TOKEN), false);
});

test('提交再多也给门户日志留位置', () => {
  const commits = Array.from({ length: 15 }, (_, index) => ({
    sha: `abcdef${index}`,
    message: `提交 ${index}`,
    date: new Date(Date.UTC(2026, 11, 7, 10, index)).toISOString(),
    files: [{ filename: 'handoffs/results-x/a.md', patch: '' }],
  }));
  const out = buildProjection({
    now: NOW,
    queue: [],
    commits,
    portal: {
      detailsComplete: true,
      tasks: [{
        id: 'a',
        topic: '三字经',
        status: '待初审',
        status_log: [
          { status: '已提交', at: '2026-12-04T01:00:00Z' },
          { status: '待初审', at: '2026-12-04T02:00:00Z' },
          { status: '生产中', at: '2026-12-04T03:00:00Z' },
          { status: '已退回', at: '2026-12-04T04:00:00Z' },
        ],
      }],
    },
    ledger: '',
  });
  assert.equal(out.log.length, 20);
  assert.equal(out.log.filter((line) => line.kind === 'portal').length, 4);
  assert.equal(out.counts.awaitingFirstReview, 1);
});

test('门户失败时保留上次的计数、审批、输入和门户日志', () => {
  const previous = {
    counts: { inProduction: 1, awaitingFirstReview: 1, awaitingFinalReview: 0 },
    approvals: { userFirst: { count: 1, waitingOn: '用户' }, yibaoFinal: { count: 0 } },
    inputs: [{ id: 'portal-orders', count: 1, active: true }],
    log: [{ at: '2026-12-05T23:20:56.253Z', kind: 'portal', text: '样片 → 待初审' }],
  };
  const out = buildProjection({
    now: NOW,
    queue: [{ name: 'Q-001-demo.md', text: QUEUE }],
    commits: [],
    portal: null,
    ledger: '',
    previous,
    retain: { portal: true },
  });
  assert.equal(out.counts.inProduction, 1);
  assert.equal(out.approvals.userFirst.waitingOn, '用户');
  assert.equal(out.inputs[0].count, 1);
  assert.equal(out.agents[0].id, 'grok');
  assert.equal(out.log.some((line) => line.kind === 'portal' && line.text === '样片 → 待初审'), true);
});

test('共享仓失败时保留队列和提交字段，门户空列表仍写成 0', () => {
  const previous = {
    agents: [{ id: 'grok', status: 'running', task: '旧单' }],
    coordinator: { status: 'running', line: '在办 旧单' },
    events: [{ at: '2026-12-06T00:00:00Z', title: '旧提交' }],
    calendar: [{ date: '2026-12-06', mark: 'done' }],
    weekStart: '2026-12-06',
    log: [{ at: '2026-12-06T00:00:00Z', kind: 'commit', text: '旧提交' }],
    weeklyReport: { weekId: '2026-W49', effectiveDeliveries: 2, firstPassRate: 1 },
  };
  const out = buildProjection({
    now: NOW,
    queue: null,
    commits: null,
    portal: { tasks: [], detailsComplete: true },
    ledger: '',
    previous,
    retain: { queue: true, commits: true, ledger: true },
  });
  assert.equal(out.agents[0].task, '旧单');
  assert.equal(out.coordinator.line, '在办 旧单');
  assert.equal(out.events[0].title, '旧提交');
  assert.equal(out.calendar[0].mark, 'done');
  assert.equal(out.weekStart, '2026-12-06');
  assert.equal(out.weeklyReport.effectiveDeliveries, 2);
  assert.equal(out.log[0].kind, 'commit');
  assert.equal(out.counts.inProduction, 0);
});

test('详情没齐时保留上次的上传数和门户日志', () => {
  const out = buildProjection({
    now: NOW,
    queue: null,
    commits: null,
    portal: { detailsComplete: false, tasks: [{ id: 'a', topic: '新单', status: '待初审', created_at: '2026-12-07T01:00:00Z' }] },
    ledger: '',
    previous: {
      inputs: [{ id: 'yibao-uploads', count: 4, active: true }],
      log: [{ at: '2026-12-05T01:00:00Z', kind: 'portal', text: '旧 → 待初审' }],
    },
    retain: { portalDetails: true },
  });
  assert.equal(out.counts.awaitingFirstReview, 1);
  assert.equal(out.inputs.find((item) => item.id === 'portal-orders').hint, '新单');
  assert.equal(out.inputs.find((item) => item.id === 'yibao-uploads').count, 4);
  assert.equal(out.log[0].text, '旧 → 待初审');
});

test('源状态时间变了不算内容变化', () => {
  const first = buildProjection({
    now: NOW,
    queue: [],
    commits: [],
    portal: null,
    ledger: '',
    sources: { portal: { status: 'error', message: '列表失败 HTTP 401', at: '2026-12-07T04:00:00Z' } },
  });
  const later = buildProjection({
    now: new Date('2026-12-07T05:00:00Z'),
    queue: [],
    commits: [],
    portal: null,
    ledger: '',
    sources: { portal: { status: 'error', message: '列表失败 HTTP 401', at: '2026-12-07T05:00:00Z' } },
  });
  assert.equal(projectionChanged(serialize(first), later), false);
  later.sources.portal.message = '列表失败 HTTP 500';
  assert.equal(projectionChanged(serialize(first), later), true);
});

test('门户游标不前进时收下已读到的任务，不把整源判失败', async () => {
  let calls = 0;
  const loaded = await loadPortal(async (url, init) => {
    calls += 1;
    assert.equal(new URL(url).origin, 'https://gongfang-site.amplify.app');
    assert.equal(init.headers.Authorization, 'Bearer ' + TOKEN);
    if (String(url).endsWith('/a')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, task: { media: { items: [] }, status_log: [] } }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, tasks: [{ id: 'a', topic: '三', status: '待初审' }], before: 'same-cursor' }),
    };
  }, TOKEN);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.portal.tasks.length, 1);
  assert.equal(loaded.portal.detailsComplete, true);
  assert.equal(calls, 3);
  assert.equal(JSON.stringify(loaded).includes(TOKEN), false);
});

test('门户 401 时保留上次门户字段，日志有地址和状态码且不含令牌', async () => {
  const logs = [];
  let written = '';
  const previous = {
    schemaVersion: 1,
    generatedAt: '2026-12-07T08:07:38.184Z',
    counts: { inProduction: 1, awaitingFirstReview: 1, awaitingFinalReview: 0 },
    approvals: { userFirst: { count: 1, title: '样片', waitingOn: '用户' }, yibaoFinal: { count: 0 } },
    inputs: [
      { id: 'portal-orders', count: 1, active: true, hint: '样片' },
      { id: 'yibao-uploads', count: 1, active: true },
    ],
    log: [{ at: '2026-12-05T23:20:56.253Z', kind: 'portal', text: '样片 → 待初审' }],
  };
  const body = Buffer.from(QUEUE).toString('base64');
  const result = await run({ AI_CLUSTER_READ_TOKEN: TOKEN, GONGFANG_REVIEW_ADMIN_TOKEN: TOKEN }, {
    fetch: async (url) => {
      const href = String(url);
      if (href.includes('gongfang')) return { ok: false, status: 401, text: async () => JSON.stringify({ error: TOKEN }) };
      if (href.includes('/contents/queue/Q-')) return { ok: true, status: 200, json: async () => ({ content: body }) };
      if (href.endsWith('/contents/queue')) return { ok: true, status: 200, json: async () => [{ name: 'Q-009-demo.md', type: 'file' }] };
      if (href.includes('/commits')) return { ok: true, status: 200, json: async () => [] };
      if (href.includes('WORKSHOP-LEDGER')) return { ok: false, status: 404, json: async () => ({ message: 'missing' }) };
      throw new Error(`unexpected ${href} ${TOKEN}`);
    },
    file: '/tmp/projection.json',
    readFile: async () => JSON.stringify(previous),
    writeFile: async (_file, text) => { written = text; },
    log: (line) => logs.push(line),
    now: () => NOW,
  });
  assert.equal(result.wrote, true);
  const next = JSON.parse(written);
  assert.equal(next.counts.inProduction, 1);
  assert.equal(next.approvals.userFirst.title, '样片');
  assert.equal(next.inputs.find((item) => item.id === 'yibao-uploads').count, 1);
  assert.equal(next.log.some((line) => line.kind === 'portal'), true);
  assert.equal(next.agents[0].id, 'grok');
  assert.equal(next.sources.portal.status, 'error');
  assert.match(next.sources.portal.message, /HTTP 401/);
  assert.equal(next.sources['ai-cluster'].status, 'ok');
  assert.match(next.sources['ai-cluster'].message, /队列 1 个文件/);
  assert.match(next.sources['ai-cluster'].message, /台账失败 HTTP 404/);
  assert.equal(JSON.stringify(next).includes(TOKEN), false);
  const joined = logs.join('\n');
  assert.equal(joined.includes(TOKEN), false);
  assert.match(joined, /portal https:\/\/gongfang-site\.amplify\.app\/portal\/workshop → 401/);
  assert.match(joined, /\[redacted\]/);
  assert.match(joined, /ai-cluster 队列 1 个文件/);
});

test('两个源都失败但已有投影时保留两边并记下 error', async () => {
  const logs = [];
  let written = '';
  const previous = {
    schemaVersion: 1,
    counts: { inProduction: 2, awaitingFirstReview: 0, awaitingFinalReview: 0 },
    agents: [{ id: 'pax', status: 'waiting', task: '旧三维' }],
    coordinator: { status: 'waiting', line: '待领 旧三维' },
    log: [{ at: '2026-12-06T00:00:00Z', kind: 'commit', text: '旧提交' }],
  };
  const result = await run({ AI_CLUSTER_READ_TOKEN: TOKEN, GONGFANG_REVIEW_ADMIN_TOKEN: TOKEN }, {
    fetch: async () => { throw new Error(`boom ${TOKEN}`); },
    file: '/tmp/projection.json',
    readFile: async () => JSON.stringify(previous),
    writeFile: async (_file, text) => { written = text; },
    log: (line) => logs.push(line),
    now: () => NOW,
  });
  assert.equal(result.wrote, true);
  const next = JSON.parse(written);
  assert.equal(next.counts.inProduction, 2);
  assert.equal(next.agents[0].id, 'pax');
  assert.equal(next.log[0].text, '旧提交');
  assert.equal(next.sources.portal.status, 'error');
  assert.equal(next.sources['ai-cluster'].status, 'error');
  assert.equal(JSON.stringify(next).includes(TOKEN), false);
  assert.equal(logs.join('\n').includes(TOKEN), false);
  assert.match(logs.join('\n'), /网络错误/);
});

test('共享仓队列能读、门户失败时只写队列侧', async () => {
  const body = Buffer.from(QUEUE).toString('base64');
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.includes('/contents/queue/Q-')) return { ok: true, json: async () => ({ content: body }) };
    if (href.endsWith('/contents/queue')) {
      return { ok: true, json: async () => [{ name: 'Q-009-demo.md', type: 'file' }] };
    }
    if (href.includes('/commits')) return { ok: false, status: 500, json: async () => ({}) };
    if (href.includes('WORKSHOP-LEDGER')) return { ok: false, status: 404, json: async () => ({}) };
    if (href.includes('gongfang')) return { ok: false, status: 401, json: async () => ({}) };
    throw new Error(href);
  };
  const cluster = await loadCluster(fetchImpl, TOKEN);
  assert.equal(cluster.ok, true);
  assert.equal(cluster.commits, null);
  assert.equal(cluster.queue.length, 1);
  const out = buildProjection({
    now: NOW, queue: cluster.queue, commits: cluster.commits, ledger: cluster.ledger, portal: null,
  });
  assert.equal(out.agents[0].id, 'grok');
  assert.equal(out.counts, undefined);
  assert.equal(out.calendar, undefined);
  assert.equal(JSON.stringify(out).includes(TOKEN), false);
});


test('限流为六个详情请求；成功时数据完整、坏批次后停止继续请求', async () => {
  const fixture = Array.from({ length: 13 }, (_, i) => ({ id: String(i), status: '待初审' }));
  for (const failure of [false, true]) {
    let active = 0, peak = 0, requests = 0;
    const result = await loadPortal(async (url) => {
      const tail = new URL(url).pathname.split('/').pop();
      if (tail === 'workshop') return Response.json({ ok: true, tasks: fixture });
      requests++;
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 7));
      active--;
      if (failure && tail === '0') return Response.json({ ok: false }, { status: 503 });
      return Response.json({ ok: true, task: { media: { items: [] }, status_log: [] } });
    }, TOKEN);
    assert.equal(peak, 6);
    assert.equal(requests, failure ? 6 : 13);
    assert.equal(result.portal.detailsComplete, !failure);
    assert.equal(result.portal.tasks.length, 13);
  }
});

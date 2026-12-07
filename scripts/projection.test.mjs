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

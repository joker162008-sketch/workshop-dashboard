// 「在跑需求」主区的纯函数：从 index.html 截出 requirements 块在沙箱里跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const block = html.match(/\/\/ requirements:begin([\s\S]*?)\/\/ requirements:end/);
assert.ok(block, 'index.html 缺 requirements 块');
const ctx = {};
vm.runInNewContext(`${block[1]}\nthis.REQ = REQ;`, ctx);
const { REQ } = ctx;
const NOW = new Date('2026-12-10T03:45:00Z');
const RAW_WORDS = /已提交|待领单|待初审|生产中|样稿待确认|待终审|处理中/;
const JARGON = /\b[0-9a-f]{7,40}\b|#\d+|PR\s*\d|REQUIRE_|media\/sign|Q-\d{3}/i;

const task = (over) => ({ topic: '千字文', format: '视频', status: '生产中', stayMinutes: 30, stayText: '30 分钟', overdue: false, red: false, claim: null, ...over });

test('映射表：七个门户环节都翻成第几步＋大白话，不露原词', () => {
  const want = {
    已提交: [1, '等接单'], 待领单: [1, '等接单'], 待初审: [1, '等确认需求'], 生产中: [2, '制作中'],
    样稿待确认: [3, '等挑样稿'], 待终审: [3, '等最后确认'], 修改中: [2, '修改中'], 已完成: [4, '已完成'],
  };
  for (const [status, [step, label]] of Object.entries(want)) {
    const r = REQ.row(task({ status }), NOW);
    assert.equal(r.step, step, status);
    assert.equal(r.stepLabel, label, status);
    assert.equal(r.total, 4);
    for (const field of [r.stepLabel, r.say, r.holder]) assert.doesNotMatch(field, RAW_WORDS, `${status}: ${field}`);
  }
});

test('在谁手上与一句话：按环节推导，生产中写领单人，没有就写执行方', () => {
  assert.equal(REQ.row(task({ status: '待初审' }), NOW).holder, '等用户确认');
  assert.equal(REQ.row(task({ status: '待终审' }), NOW).holder, '等怡宝确认');
  assert.equal(REQ.row(task({ status: '样稿待确认' }), NOW).say, '等怡宝挑样稿');
  assert.equal(REQ.row(task({ status: '待终审' }), NOW).say, '等怡宝最后确认');
  assert.equal(REQ.row(task({ status: '已提交' }), NOW).holder, '等执行方接单');
  assert.equal(REQ.row(task(), NOW).say, '制作中，执行方在做');
  const claimed = REQ.row(task({ claim: { waiting: [], claimed: ['devin'], overdue: false } }), NOW);
  assert.equal(claimed.say, '制作中，Devin 在做');
  assert.equal(claimed.holder, 'Devin 在做');
  assert.equal(REQ.row(task({ status: '修改中' }), NOW).holder, '', '推导不出就留空');
});

test('超期：写卡住了、已等多久、卡在谁身上', () => {
  const r = REQ.row(task({ status: '待终审', stayText: '6 小时 49 分钟', overdue: true, red: true }), NOW);
  assert.equal(r.red, true);
  assert.equal(r.say, '卡住了，已等 6 小时 49 分钟，卡在怡宝最后确认');
  assert.equal(REQ.row(task({ red: true }), NOW).say, '卡住了，已等 30 分钟，卡在执行方制作');
});

test('表外状态：原词照显示并报出来，不吞', () => {
  const res = REQ.rows({ portal: { tasks: [task({ status: '处理中' })] } }, NOW);
  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0].step, null);
  assert.equal(res.rows[0].stepLabel, '处理中');
  assert.equal(res.rows[0].say, '处理中');
  assert.deepEqual([...res.unknown], ['处理中']);
});

test('排序：超期优先，再按已等时长倒序；缺 stayText 时按进入时间算', () => {
  const res = REQ.rows({ portal: { tasks: [
    task({ topic: 'A', stayMinutes: 900 }),
    task({ topic: 'B', stayMinutes: 10, red: true }),
    task({ topic: 'C', stayMinutes: 400, overdue: true }),
    task({ topic: 'D', stayMinutes: undefined, stayText: undefined, enteredAt: '2026-12-09T03:45:00Z' }),
  ] } }, NOW);
  assert.deepEqual([...res.rows.map((r) => r.topic)], ['C', 'B', 'D', 'A']);
  assert.equal(res.rows[2].wait, '1 天');
});

test('缺 portal.tasks 返回 null（页面显示待接入）；空数组是真实空态', () => {
  assert.equal(REQ.rows({}, NOW).rows, null);
  assert.equal(REQ.rows(null, NOW).rows, null);
  assert.equal(REQ.rows({ portal: { tasks: [] } }, NOW).rows.length, 0);
});

test('数据更新时间：新加坡时间 HH:MM，非当日带日期', () => {
  assert.equal(REQ.updatedText('2026-12-10T03:41:56.793Z', NOW), '数据更新于 11:41');
  assert.equal(REQ.updatedText('2026-12-09T03:41:56Z', NOW), '数据更新于 12 月 9 日 11:41');
  assert.equal(REQ.updatedText('坏时间', NOW), null);
});

test('v2 投影样例：每条在跑需求的上屏文字不含提交号、PR 号、开关名、原词', async () => {
  const raw = JSON.parse(await fs.readFile(path.join(ROOT, 'scripts', 'fixtures', 'projection.v2.json'), 'utf8'));
  const res = REQ.rows(raw, NOW);
  assert.ok(res.rows.length >= 1);
  for (const r of res.rows) {
    const shown = [r.stepLabel, r.say, r.holder, r.wait].join(' ');
    assert.doesNotMatch(shown, JARGON, shown);
    if (r.known) assert.doesNotMatch(shown, RAW_WORDS, shown);
  }
});

test('门户卡：有 portal 段显示正常、在产几件、数据更新时间；读失败写卡住；没有 portal 段才待接入', async () => {
  const raw = JSON.parse(await fs.readFile(path.join(ROOT, 'scripts', 'fixtures', 'projection.v2.json'), 'utf8'));
  const card = REQ.portalCard(raw, NOW);
  assert.equal(card.status, '正常');
  assert.match(card.task, /^门户正常，在产 \d+ 件$/);
  assert.match(card.when, /^数据更新于 /);
  const down = REQ.portalCard({ ...raw, sources: { portal: { status: 'error', at: '2026-12-10T03:30:00Z' } } }, NOW);
  assert.equal(down.status, '卡住');
  assert.equal(down.when, '数据更新于 11:30');
  assert.equal(REQ.portalCard({ counts: { inProduction: 1 } }, NOW), null);
  assert.equal(REQ.portalCard({ portal: {}, generatedAt: '2026-12-10T03:41:00Z' }, NOW).task, '门户正常');
});

test('页面撤下事件链与实时执行日志（投影数据照留）', () => {
  assert.doesNotMatch(html, /事件链|实时执行日志|id="events"|id="log"/);
});

test('新鲜度只读 heartbeatAt：内容 57 分钟没变但心跳新鲜，数据更新于显示心跳时间；generatedAt 只作内容更新于', () => {
  const raw = { schemaVersion: 2, generatedAt: '2026-12-10T02:48:00Z', heartbeatAt: '2026-12-10T03:44:00Z', portal: {}, counts: { inProduction: 1 }, sources: { portal: { status: 'ok', at: '2026-12-10T02:48:00Z' } } };
  assert.equal(REQ.freshAt(raw), '2026-12-10T03:44:00Z');
  assert.equal(REQ.updatedText(REQ.freshAt(raw), NOW), '数据更新于 11:44');
  assert.equal(REQ.portalCard(raw, NOW).when, '数据更新于 11:44', '门户卡也按心跳，不按 sources.portal.at / generatedAt');
  assert.equal(REQ.freshAt({ generatedAt: '2026-12-10T02:48:00Z' }), '2026-12-10T02:48:00Z', '旧投影无心跳才退回 generatedAt');
  assert.equal(REQ.freshAt({ generatedAt: 'x', heartbeatAt: 'y' }), null);
  assert.equal(REQ.freshAt(null), null);
  const down = REQ.portalCard({ ...raw, sources: { portal: { status: 'error', at: '2026-12-10T03:30:00Z' } } }, NOW);
  assert.equal(down.when, '数据更新于 11:30', '门户没连上时仍显示上次读到门户的时间');
  assert.doesNotMatch(html.replace(/\/\/ requirements:begin[\s\S]*?\/\/ requirements:end/, ''), /formatWhen\(raw\.generatedAt, true\)|updatedText\(state\.raw\.generatedAt/, '顶栏与主区不再按 generatedAt 判新鲜度');
});

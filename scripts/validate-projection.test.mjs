import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadSchema, validate } from './validate-projection.mjs';
import { buildProjection } from './projection.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'scripts', 'fixtures');
const schema = await loadSchema();
const read = async (name) => JSON.parse(await fs.readFile(path.join(FIXTURES, name), 'utf8'));
const v1 = await read('projection.v1.json');
const v2 = await read('projection.v2.json');
const clone = (value) => structuredClone(value);
const red = (value, pattern) => {
  const errors = validate(schema, value);
  assert.ok(errors.length > 0, '应当不通过');
  if (pattern) assert.match(errors.join('\n'), pattern);
};

test('v1 样例、v2 样例（gongfang-site #17 自测同组造数）、v2 缺状态目录样例都通过', async () => {
  for (const name of ['projection.v1.json', 'projection.v2.json', 'projection.v2-executors-missing.json']) {
    assert.deepEqual(validate(schema, await read(name)), [], name);
  }
  assert.deepEqual(validate(schema, JSON.parse(await fs.readFile(path.join(ROOT, 'data', 'projection.json'), 'utf8'))), []);
});

test('v2 样例与 #17 自测报告一致', () => {
  assert.equal(v2.schemaVersion, 2);
  assert.deepEqual(v2.executors.map((row) => row.executor), ['devin', 'codex', 'grok', 'serena', 'modal', 'pax']);
  assert.deepEqual(v2.executors.filter((row) => row.state === 'working').map((row) => row.executor), ['devin', 'grok']);
  assert.equal(v2.executors.some((row) => row.stale), false);
  assert.equal(v2.sources.executors.message, '执行方状态 6/6（stale 0）');
  assert.equal(v2.northStar.doneThisWeek, 2);
  assert.deepEqual(v2.northStar.firstPassRate, { rate: 0.4, passed: 2, failed: 3, decided: 5 });
  assert.equal(v2.northStar.inProduction, 3);
  assert.equal(v2.northStar.week.start, '2026-12-06T16:00:00.000Z');
});

test('本仓投影脚本产出的 v1 投影通过 schema', () => {
  const out = buildProjection({ now: new Date('2026-12-07T04:00:00Z'), queue: [], commits: [], portal: { tasks: [], detailsComplete: true }, ledger: '' });
  assert.equal(out.schemaVersion, 1);
  assert.deepEqual(validate(schema, out), []);
});

test('v2 两段都是可选段：缺省或 null 都通过', () => {
  const bare = clone(v2);
  delete bare.executors;
  delete bare.northStar;
  assert.deepEqual(validate(schema, bare), []);
  assert.deepEqual(validate(schema, { ...clone(v2), executors: null, northStar: null }), []);
  assert.deepEqual(validate(schema, { schemaVersion: 2 }), []);
});

test('schemaVersion 只认 1 和 2', () => {
  red({ ...clone(v2), schemaVersion: 3 }, /schemaVersion：只认 1\/2/);
  red({ ...clone(v1), schemaVersion: '2' }, /schemaVersion/);
  const none = clone(v1);
  delete none.schemaVersion;
  red(none, /缺必填字段 schemaVersion/);
});

test('v1 不得带 executors / northStar', () => {
  red({ ...clone(v1), executors: v2.executors }, /\$\.executors：此处不允许出现/);
  red({ ...clone(v1), northStar: v2.northStar }, /\$\.northStar：此处不允许出现/);
});

test('executors 字段校验', () => {
  const cases = [
    [(row) => { row.state = 'busy'; }, /state：只认/],
    [(row) => { row.executor = 'r740'; }, /executor：只认/],
    [(row) => { row.current_task = null; }, /current_task：类型应为 string/],
    [(row) => { delete row.current_task; }, /缺必填字段 current_task/],
    [(row) => { row.current_task = '   '; }, /current_task：不匹配/],
    [(row) => { row.updated_at = '2026-12-08T17:46:35'; }, /updated_at：不是带时区/],
    [(row) => { delete row.updated_at; }, /缺必填字段 updated_at/],
    [(row) => { row.detail_url = 'http://example.com/x'; }, /detail_url：不匹配/],
    [(row) => { row.stale = 'false'; }, /stale：类型应为 boolean/],
  ];
  for (const [mutate, pattern] of cases) {
    const bad = clone(v2);
    mutate(bad.executors[0]);
    red(bad, pattern);
  }
  const idle = clone(v2);
  idle.executors[1].current_task = null;
  assert.deepEqual(validate(schema, idle), []);
  red({ ...clone(v2), executors: { devin: 'working' } }, /executors：类型应为 array\/null/);
});

test('sources.executors 字段校验', () => {
  const missing = clone(v2);
  missing.sources.executors.missing = ['foo'];
  red(missing, /missing\[0\]：只认/);
  const invalid = clone(v2);
  invalid.sources.executors.invalid = [{ file: 'x.json' }];
  red(invalid, /缺必填字段 error/);
  const status = clone(v2);
  status.sources.executors.status = 'partial';
  red(status, /sources\.executors\.status：只认/);
});

test('northStar 字段校验', () => {
  const cases = [
    [(ns) => { ns.schema = 'north-star/v2'; }, /northStar\.schema：应为/],
    [(ns) => { ns.firstPassRate.rate = 1.5; }, /rate：不应大于 1/],
    [(ns) => { ns.firstPassRate.decided = 0; }, /decided：不应小于 1/],
    [(ns) => { ns.firstPassRate.passed = 1.5; }, /passed：类型应为 integer/],
    [(ns) => { delete ns.firstPassRate; }, /缺必填字段 firstPassRate/],
    [(ns) => { ns.doneThisWeek = -1; }, /doneThisWeek：不应小于 0/],
    [(ns) => { ns.inProduction = '3'; }, /inProduction：类型应为 integer/],
    [(ns) => { ns.week.start = '本周一'; }, /week\.start：不是带时区/],
    [(ns) => { ns.week.weekStartsOn = 'sunday'; }, /weekStartsOn：只认/],
  ];
  for (const [mutate, pattern] of cases) {
    const bad = clone(v2);
    mutate(bad.northStar);
    red(bad, pattern);
  }
});

test('schema 用到未实现的关键字时报错，不静默放过', () => {
  assert.throws(() => validate({ type: 'object', minProperties: 1 }, {}), /未实现的关键字 minProperties/);
});

test('命令行：通过退出 0，不符退出 1，读不到退出 2', async () => {
  const run = (args) => promisify(execFile)(process.execPath, ['scripts/validate-projection.mjs', ...args], { cwd: ROOT })
    .then((r) => ({ code: 0, out: r.stdout }), (err) => ({ code: err.code, out: err.stdout }));
  const ok = await run(['scripts/fixtures/projection.v1.json', 'scripts/fixtures/projection.v2.json']);
  assert.equal(ok.code, 0);
  assert.match(ok.out, /✓ scripts\/fixtures\/projection\.v1\.json（schemaVersion 1）/);
  assert.match(ok.out, /✓ scripts\/fixtures\/projection\.v2\.json（schemaVersion 2）/);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'projection-validate-'));
  try {
    const bad = path.join(dir, 'bad.json');
    await fs.writeFile(bad, JSON.stringify({ ...v1, executors: [] }));
    const no = await run([bad]);
    assert.equal(no.code, 1);
    assert.match(no.out, /\$\.executors：此处不允许出现/);
    const gone = await run([path.join(dir, 'nope.json')]);
    assert.equal(gone.code, 2);
    assert.match(gone.out, /读不到或不是合法 JSON/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

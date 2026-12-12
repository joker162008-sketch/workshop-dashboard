#!/usr/bin/env node
// 按 data/projection.schema.json 校验投影 JSON，只用 Node 内置能力。
// 只实现本 schema 用到的 JSON Schema 2020-12 关键字；schema 里出现未实现的关键字直接报错，不静默放过。
// 用法：node scripts/validate-projection.mjs [文件…]（缺省校验 v1 / v2 样例）；全部通过退出 0，任一不通过退出 1，读不到文件退出 2。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SCHEMA_FILE = path.join(ROOT, 'data', 'projection.schema.json');

const ANNOTATIONS = new Set(['$schema', '$id', 'title', 'description']);
const KEYWORDS = new Set(['type', 'const', 'enum', 'required', 'properties', 'additionalProperties', 'items', '$ref',
  'pattern', 'format', 'minimum', 'maximum', 'allOf', 'if', 'then', 'else', '$defs']);
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
}

function typeMatches(value, type) {
  const actual = typeOf(value);
  return actual === type || (type === 'number' && actual === 'integer');
}

function equal(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function resolve(root, ref) {
  if (!ref.startsWith('#/')) throw new Error(`只支持本文件内 $ref：${ref}`);
  let node = root;
  for (const part of ref.slice(2).split('/')) {
    node = node?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    if (node === undefined) throw new Error(`$ref 指向不存在：${ref}`);
  }
  return node;
}

function check(root, schema, value, at, errors) {
  if (schema === true) return;
  if (schema === false) { errors.push(`${at}：此处不允许出现`); return; }
  for (const key of Object.keys(schema)) {
    if (!ANNOTATIONS.has(key) && !KEYWORDS.has(key)) throw new Error(`schema 用了校验脚本未实现的关键字 ${key}（${at}）`);
  }
  if (schema.$ref) check(root, resolve(root, schema.$ref), value, at, errors);
  if (schema.allOf) for (const sub of schema.allOf) check(root, sub, value, at, errors);
  if (schema.if !== undefined) {
    const probe = [];
    check(root, schema.if, value, at, probe);
    const branch = probe.length ? schema.else : schema.then;
    if (branch !== undefined) check(root, branch, value, at, errors);
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => typeMatches(value, type))) {
      errors.push(`${at}：类型应为 ${types.join('/')}，实为 ${typeOf(value)}`);
      return;
    }
  }
  if ('const' in schema && !equal(value, schema.const)) errors.push(`${at}：应为 ${JSON.stringify(schema.const)}，实为 ${JSON.stringify(value)}`);
  if (schema.enum && !schema.enum.some((item) => equal(item, value))) errors.push(`${at}：只认 ${schema.enum.map((item) => JSON.stringify(item)).join('/')}，实为 ${JSON.stringify(value)}`);
  if (typeof value === 'string') {
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) errors.push(`${at}：不匹配 ${schema.pattern}`);
    if (schema.format === 'date-time' && !(DATE_TIME.test(value) && Number.isFinite(Date.parse(value)))) errors.push(`${at}：不是带时区的 ISO 8601 时间：${value}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}：不应小于 ${schema.minimum}，实为 ${value}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}：不应大于 ${schema.maximum}，实为 ${value}`);
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    value.forEach((item, index) => check(root, schema.items, item, `${at}[${index}]`, errors));
  }
  if (typeOf(value) === 'object') {
    for (const key of schema.required || []) if (!(key in value)) errors.push(`${at}：缺必填字段 ${key}`);
    const props = schema.properties || {};
    for (const [key, item] of Object.entries(value)) {
      if (key in props) check(root, props[key], item, `${at}.${key}`, errors);
      else if (schema.additionalProperties !== undefined) check(root, schema.additionalProperties, item, `${at}.${key}`, errors);
    }
  }
}

export function validate(schema, value) {
  const errors = [];
  check(schema, schema, value, '$', errors);
  return errors;
}

export async function loadSchema(file = SCHEMA_FILE) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function main(argv) {
  const files = argv.length ? argv : ['projection.v1.json', 'projection.v2.json', 'projection.v2-executors-missing.json'].map((name) => path.join(ROOT, 'scripts', 'fixtures', name));
  const schema = await loadSchema();
  let code = 0;
  for (const file of files) {
    let value;
    try {
      value = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (err) {
      process.stdout.write(`✗ ${file}：读不到或不是合法 JSON（${err instanceof SyntaxError ? err.message : err.code || err.message}）\n`);
      code = 2;
      continue;
    }
    const errors = validate(schema, value);
    if (errors.length) {
      process.stdout.write(`✗ ${file}（schemaVersion ${JSON.stringify(value?.schemaVersion)}）：${errors.length} 处不符\n${errors.map((line) => `  - ${line}`).join('\n')}\n`);
      if (code === 0) code = 1;
    } else {
      process.stdout.write(`✓ ${file}（schemaVersion ${value.schemaVersion}）\n`);
    }
  }
  return code;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  process.exitCode = await main(process.argv.slice(2));
}

// 把门户任务列表和 ai-cluster 队列 / 提交投影成 data/projection.json。
// 读不到的源整段省略，不写 0、不写占位。令牌只放在请求头里，不进日志和投影正文。

const CLUSTER = 'joker162008-sketch/ai-cluster';
const PORTAL = 'https://gongfang.derex.cc.cd';
const EXECUTOR = { r740: 'grok', devin: 'devin', pax: 'pax' };
const QUEUE_STATUS = { pending: 'waiting', claimed: 'running', done: 'done', failed: 'blocked' };
const RANK = { running: 4, waiting: 3, blocked: 2, done: 1 };
const IN_PRODUCTION = new Set(['处理中', '生产中', '修改中']);
const NEW_ORDER = new Set(['已提交', '待初审']);
const AGENT_ORDER = ['devin', 'grok', 'pax'];

export function singaporeDate(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

export function toIso(value) {
  if (!value || typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (match) return `${match[1]}T${match[2]}:${match[3] || '00'}+08:00`;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

export function parseQueueFile(name, text) {
  if (!/^Q-\d{3,}-[A-Za-z0-9-]+\.md$/.test(name)) return null;
  const fields = {};
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) break;
    const match = line.match(/^([A-Za-z_]+):\s*(.*)$/);
    if (!match) break;
    fields[match[1].toLowerCase()] = match[2].trim();
  }
  const agent = EXECUTOR[(fields.executor || '').toLowerCase()];
  const status = QUEUE_STATUS[(fields.status || '').toLowerCase()];
  if (!agent || !status) return null;
  return {
    name,
    agent,
    status,
    task: fields.taskbook || name.replace(/\.md$/, ''),
    result: fields.result || '',
    claimedAt: toIso(fields.claimed_at),
    doneAt: toIso(fields.done_at),
  };
}

// 台账是散文表，没有周界。只认这段机器可读块，缺任何一项就整段不要。
export function parseLedger(text) {
  const match = String(text || '').match(/<!--\s*projection-weekly\s*([\s\S]*?)-->/);
  if (!match) return null;
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const item = line.match(/^\s*([A-Za-z]+):\s*(.*?)\s*$/);
    if (item) fields[item[1]] = item[2];
  }
  const deliveries = Number(fields.effectiveDeliveries);
  const rate = Number(fields.firstPassRate);
  const weekId = fields.weekId || '';
  if (!Number.isFinite(deliveries) || deliveries < 0 || !Number.isFinite(rate) || rate < 0 || rate > 1 || !weekId) {
    return null;
  }
  return { weekId, effectiveDeliveries: deliveries, firstPassRate: rate };
}

function firstLine(text, max) {
  const line = String(text || '').split(/\r?\n/)[0].trim();
  return line.length > max ? line.slice(0, max) : line;
}

function isHandoff(file) {
  if (/^handoffs\/results-/.test(file.filename || '')) return true;
  return /^queue\/Q-\d+-/.test(file.filename || '') && /(^|\n)\+status:\s*done\b/.test(file.patch || '');
}

function enteredAt(task) {
  const log = Array.isArray(task.status_log) ? task.status_log : [];
  for (let i = log.length - 1; i >= 0; i -= 1) {
    if (log[i] && log[i].status === task.status && log[i].at) return log[i].at;
  }
  return task.updated_at || task.created_at || null;
}

function approval(tasks, status, waitingOn) {
  const rows = tasks.filter((task) => task.status === status);
  const out = { waitingOn, count: rows.length };
  if (!rows.length) return { count: 0 };
  const dated = rows
    .map((task) => ({ task, at: enteredAt(task) }))
    .sort((a, b) => timeValue(a.at) - timeValue(b.at));
  const topics = rows.map((task) => firstLine(task.topic, 80)).filter(Boolean);
  if (topics[0]) out.title = topics[0];
  if (dated[0] && dated[0].at) out.waitingSince = dated[0].at;
  if (topics.length > 1) out.detail = topics.slice(0, 6).join('、');
  return out;
}

function agentsFromQueue(items) {
  const grouped = new Map();
  for (const item of items) {
    const list = grouped.get(item.agent) || [];
    list.push(item);
    grouped.set(item.agent, list);
  }
  const agents = [];
  for (const id of AGENT_ORDER) {
    const list = grouped.get(id);
    if (!list || !list.length) continue;
    list.sort((a, b) => (RANK[b.status] - RANK[a.status]) || String(b.doneAt || b.claimedAt || '').localeCompare(String(a.doneAt || a.claimedAt || '')));
    const top = list[0];
    const agent = { id, status: top.status, task: top.task };
    if (top.result) agent.chips = [top.result.replace(/\/$/, '').split('/').pop()];
    agents.push(agent);
  }
  return agents;
}

function coordinatorFrom(items) {
  if (!items.length) return { status: 'idle', line: '队列暂无在办单' };
  const ranked = items.slice().sort((a, b) => (RANK[b.status] - RANK[a.status]) || String(b.claimedAt || b.doneAt || '').localeCompare(String(a.claimedAt || a.doneAt || '')));
  const top = ranked[0];
  const verb = { running: '在办', waiting: '待领', blocked: '卡住', done: '最近完成' }[top.status] || '队列';
  return { status: top.status === 'done' ? 'done' : top.status, line: `${verb} ${top.task}` };
}

function calendarMarks(now, commits, items) {
  const start = weekMonday(singaporeDate(now));
  const end = addDays(start, 6);
  const marks = new Map();
  const put = (iso, mark) => {
    if (!iso) return;
    const day = iso.slice(0, 10);
    if (day < start || day > end) return;
    if (mark === 'done' || !marks.has(day)) marks.set(day, mark);
  };
  for (const commit of commits) {
    const day = commit.date ? singaporeDate(new Date(commit.date)) : null;
    const handoff = (commit.files || []).some(isHandoff);
    put(day, handoff ? 'done' : 'active');
  }
  for (const item of items) {
    if (item.doneAt) put(item.doneAt, 'done');
    else if (item.claimedAt) put(item.claimedAt, 'active');
  }
  return [...marks.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, mark]) => ({ date, mark }));
}

function weekMonday(iso) {
  const parts = iso.split('-').map(Number);
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const day = date.getUTCDay();
  return addDays(iso, day === 0 ? -6 : 1 - day);
}

function addDays(iso, n) {
  const parts = iso.split('-').map(Number);
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

function commitEntries(commits) {
  const log = [];
  const events = [];
  for (const commit of commits) {
    const title = firstLine(commit.message, 160);
    if (!title) continue;
    log.push({ at: commit.date, kind: 'commit', text: title });
    events.push({ at: commit.date, title, detail: String(commit.sha || '').slice(0, 7) });
    const paths = (commit.files || []).filter(isHandoff).map((file) => file.filename);
    if (paths.length) {
      log.push({ at: commit.date, kind: 'handoff', text: `回交 ${paths.slice(0, 3).join('、')}` });
    }
  }
  return { log, events };
}

function portalLog(tasks) {
  const lines = [];
  for (const task of tasks) {
    const topic = firstLine(task.topic, 80) || '门户任务';
    for (const entry of Array.isArray(task.status_log) ? task.status_log : []) {
      if (!entry || !entry.status || !entry.at) continue;
      lines.push({ at: entry.at, kind: 'portal', text: `${topic} → ${entry.status}` });
    }
  }
  return lines;
}

function timeValue(value) {
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : 0;
}

function byTimeDesc(a, b) {
  return timeValue(b.at) - timeValue(a.at);
}

export function buildProjection(input) {
  const now = input.now instanceof Date ? input.now : new Date(input.now);
  const queue = input.queue == null ? null : input.queue.map((file) => parseQueueFile(file.name, file.text)).filter(Boolean);
  const commits = input.commits == null ? null : input.commits;
  const portal = input.portal == null ? null : input.portal;
  if (queue == null && commits == null && portal == null) return null;

  const out = { schemaVersion: 1, generatedAt: now.toISOString() };
  if (queue) {
    const agents = agentsFromQueue(queue);
    if (agents.length) out.agents = agents;
    out.coordinator = coordinatorFrom(queue);
  }
  if (commits) {
    const made = commitEntries(commits);
    const logs = made.log.slice();
    if (portal && portal.detailsComplete) logs.push(...portalLog(portal.tasks));
    out.log = logs.sort(byTimeDesc).slice(0, 20);
    out.events = made.events.sort(byTimeDesc).slice(0, 12);
    out.weekStart = singaporeDate(now);
    out.calendar = calendarMarks(now, commits, queue || []);
  } else if (portal && portal.detailsComplete) {
    const logs = portalLog(portal.tasks).sort(byTimeDesc).slice(0, 20);
    if (logs.length) out.log = logs;
  }
  if (portal) {
    const tasks = portal.tasks;
    out.counts = {
      inProduction: tasks.filter((task) => IN_PRODUCTION.has(task.status)).length,
      awaitingFirstReview: tasks.filter((task) => task.status === '待初审').length,
      awaitingFinalReview: tasks.filter((task) => task.status === '待终审').length,
    };
    out.approvals = {
      userFirst: approval(tasks, '待初审', '用户'),
      yibaoFinal: approval(tasks, '待终审', '怡宝'),
    };
    const fresh = tasks.filter((task) => NEW_ORDER.has(task.status));
    const newest = fresh.slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
    const orders = { id: 'portal-orders', count: fresh.length, active: fresh.length > 0 };
    if (newest && newest.topic) orders.hint = firstLine(newest.topic, 80);
    const inputs = [orders];
    if (portal.detailsComplete) {
      const uploads = tasks.reduce((sum, task) => sum + (Array.isArray(task.media && task.media.items) ? task.media.items.length : 0), 0);
      inputs.push({ id: 'yibao-uploads', count: uploads, active: uploads > 0 });
    }
    out.inputs = inputs;
  }
  const report = parseLedger(input.ledger);
  if (report) out.weeklyReport = report;
  return out;
}

export function serialize(value) {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key]);
    return out;
  }
  return value;
}

export function projectionChanged(previousText, next) {
  if (!next) return false;
  let previous = null;
  if (previousText && String(previousText).trim()) {
    try { previous = JSON.parse(previousText); } catch { previous = null; }
  }
  if (!previous) return true;
  const strip = (obj) => {
    const copy = { ...obj };
    delete copy.generatedAt;
    return serialize(copy);
  };
  return strip(previous) !== strip(next);
}

function headers(token, accept) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: accept,
    'User-Agent': 'workshop-dashboard-projection',
  };
}

async function getJson(fetchImpl, url, token, accept) {
  const response = await fetchImpl(url, { headers: headers(token, accept) });
  if (!response.ok) throw new Error(`http ${response.status}`);
  return response.json();
}

export async function loadCluster(fetchImpl, token) {
  const root = `https://api.github.com/repos/${CLUSTER}`;
  let queue = null;
  let commits = null;
  let ledger = '';
  try {
    const listing = await getJson(fetchImpl, `${root}/contents/queue`, token, 'application/vnd.github+json');
    if (!Array.isArray(listing)) throw new Error('http queue');
    const files = [];
    for (const item of listing) {
      if (!item || item.type !== 'file' || !/^Q-\d{3,}-/.test(item.name)) continue;
      const file = await getJson(fetchImpl, `${root}/contents/queue/${encodeURIComponent(item.name)}`, token, 'application/vnd.github+json');
      files.push({ name: item.name, text: Buffer.from(String(file.content || '').replace(/\n/g, ''), 'base64').toString('utf8') });
    }
    queue = files;
  } catch {
    queue = null;
  }
  try {
    const listed = await getJson(fetchImpl, `${root}/commits?per_page=15`, token, 'application/vnd.github+json');
    if (!Array.isArray(listed)) throw new Error('http commits');
    commits = [];
    for (const item of listed) {
      const detail = await getJson(fetchImpl, `${root}/commits/${item.sha}`, token, 'application/vnd.github+json');
      commits.push({
        sha: item.sha,
        message: detail.commit && detail.commit.message,
        date: detail.commit && detail.commit.author && detail.commit.author.date,
        files: Array.isArray(detail.files) ? detail.files.map((file) => ({ filename: file.filename, patch: file.patch || '' })) : [],
      });
    }
  } catch {
    commits = null;
  }
  try {
    const file = await getJson(fetchImpl, `${root}/contents/handoffs/WORKSHOP-LEDGER.md`, token, 'application/vnd.github+json');
    ledger = Buffer.from(String(file.content || '').replace(/\n/g, ''), 'base64').toString('utf8');
  } catch {
    ledger = '';
  }
  return { ok: queue != null || commits != null, queue, commits, ledger };
}

export async function loadPortal(fetchImpl, token) {
  const tasks = [];
  let before = null;
  try {
    for (let page = 0; page < 20; page += 1) {
      const url = new URL(`${PORTAL}/portal/workshop`);
      if (before) url.searchParams.set('before', before);
      const body = await getJson(fetchImpl, url, token, 'application/json');
      if (!body || body.ok !== true || !Array.isArray(body.tasks)) throw new Error('http portal');
      tasks.push(...body.tasks);
      if (!body.before) break;
      before = body.before;
      if (page === 19) throw new Error('http portal');
    }
  } catch {
    return { ok: false };
  }
  let detailsComplete = tasks.length <= 60;
  if (detailsComplete) {
    for (const summary of tasks) {
      try {
        const body = await getJson(fetchImpl, `${PORTAL}/portal/workshop/${summary.id}`, token, 'application/json');
        if (!body || body.ok !== true || !body.task) throw new Error('http portal');
        summary.media = body.task.media;
        summary.status_log = body.task.status_log;
        if (body.task.updated_at) summary.updated_at = body.task.updated_at;
      } catch {
        detailsComplete = false;
        break;
      }
    }
  }
  return { ok: true, portal: { tasks, detailsComplete } };
}

export async function run(env, io) {
  const clusterToken = String(env.AI_CLUSTER_READ_TOKEN || '').trim();
  const portalToken = String(env.GONGFANG_REVIEW_ADMIN_TOKEN || '').trim();
  if (!clusterToken && !portalToken) {
    io.log('未配置 AI_CLUSTER_READ_TOKEN 与 GONGFANG_REVIEW_ADMIN_TOKEN，不写入投影。');
    return { wrote: false, reason: 'no-secrets' };
  }
  const now = io.now ? io.now() : new Date();
  const cluster = clusterToken ? await loadCluster(io.fetch, clusterToken) : { ok: false, queue: null, commits: null, ledger: '' };
  const portal = portalToken ? await loadPortal(io.fetch, portalToken) : { ok: false };
  if (!cluster.ok && !portal.ok) {
    io.log('数据源都没有读到，不写入投影。');
    return { wrote: false, reason: 'sources-failed' };
  }
  const next = buildProjection({
    now,
    queue: cluster.queue,
    commits: cluster.commits,
    ledger: cluster.ledger,
    portal: portal.ok ? portal.portal : null,
  });
  if (!next) return { wrote: false, reason: 'empty' };
  let previous = '';
  try { previous = await io.readFile(io.file); } catch { previous = ''; }
  if (!projectionChanged(previous, next)) {
    io.log('投影内容无变化，不提交。');
    return { wrote: false, reason: 'unchanged' };
  }
  await io.writeFile(io.file, serialize(next));
  io.log('已写入投影。');
  return { wrote: true };
}

import { pathToFileURL } from 'node:url';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { readFile, writeFile } = await import('node:fs/promises');
  run(process.env, {
    fetch: globalThis.fetch,
    file: new URL('../data/projection.json', import.meta.url),
    readFile: (file) => readFile(file, 'utf8'),
    writeFile: (file, text) => writeFile(file, text),
    log: (line) => console.log(line),
  }).catch((err) => {
    console.error(String(err && err.message || err).replace(/Bearer\s+\S+/gi, 'Bearer [redacted]'));
    process.exit(1);
  });
}

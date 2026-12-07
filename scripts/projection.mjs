// 把门户任务列表和 ai-cluster 队列 / 提交投影成 data/projection.json。
// 两个源各自读取。某一源失败时保留 projection.json 里该源上一次的字段，并在 sources 记下 ok/error。
// 不写 0 冒充没读到的新数据。令牌只放在请求头里，不进日志和投影正文。

const CLUSTER = 'joker162008-sketch/ai-cluster';
// 投影用 Amplify 官方入口；不依赖门户自定义域名的 DNS／证书配置。
const PORTAL = 'https://gongfang-site.amplify.app';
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

function kindLines(entries, kinds) {
  if (!Array.isArray(entries)) return [];
  return entries.filter((item) => item && kinds.includes(item.kind) && item.text);
}

// 两路都有日志时先各留几条，再按时间填满。只按时间取前 20 会把较早的门户行全部挤掉。
export function mergeLog(clusterLines, portalLines, limit = 20) {
  const rank = (lines) => (Array.isArray(lines) ? lines : []).filter((item) => item && item.text).slice().sort(byTimeDesc);
  const cluster = rank(clusterLines);
  const portal = rank(portalLines);
  if (!cluster.length) return portal.slice(0, limit);
  if (!portal.length) return cluster.slice(0, limit);
  const reserve = Math.min(4, cluster.length, portal.length, Math.floor(limit / 2));
  const picked = [];
  const seen = new Set();
  const push = (item) => {
    if (!item || seen.has(item) || picked.length >= limit) return;
    seen.add(item);
    picked.push(item);
  };
  for (let i = 0; i < reserve; i += 1) {
    push(cluster[i]);
    push(portal[i]);
  }
  const rest = cluster.slice(reserve).concat(portal.slice(reserve)).sort(byTimeDesc);
  for (const item of rest) push(item);
  return picked.sort(byTimeDesc);
}

export function buildProjection(input) {
  const now = input.now instanceof Date ? input.now : new Date(input.now);
  const queue = input.queue == null ? null : input.queue.map((file) => parseQueueFile(file.name, file.text)).filter(Boolean);
  const commits = input.commits == null ? null : input.commits;
  const portal = input.portal == null ? null : input.portal;
  const previous = input.previous && typeof input.previous === 'object' && !Array.isArray(input.previous) ? input.previous : null;
  const retain = input.retain && typeof input.retain === 'object' ? input.retain : {};
  const carrying = Boolean(previous && (retain.queue || retain.commits || retain.ledger || retain.portal || retain.portalDetails));
  if (queue == null && commits == null && portal == null && !carrying && !input.sources) return null;

  const out = { schemaVersion: 1, generatedAt: now.toISOString() };
  if (queue) {
    const agents = agentsFromQueue(queue);
    if (agents.length) out.agents = agents;
    out.coordinator = coordinatorFrom(queue);
  } else if (retain.queue && previous) {
    if (Array.isArray(previous.agents) && previous.agents.length) out.agents = previous.agents;
    if (previous.coordinator && typeof previous.coordinator === 'object' && !Array.isArray(previous.coordinator)) {
      out.coordinator = previous.coordinator;
    }
  }
  let clusterLines = [];
  if (commits) {
    const made = commitEntries(commits);
    clusterLines = made.log;
    out.events = made.events.sort(byTimeDesc).slice(0, 12);
    out.weekStart = singaporeDate(now);
    out.calendar = calendarMarks(now, commits, queue || []);
  } else if (retain.commits && previous) {
    if (Array.isArray(previous.events)) out.events = previous.events;
    if (Array.isArray(previous.calendar)) out.calendar = previous.calendar;
    if (typeof previous.weekStart === 'string') out.weekStart = previous.weekStart;
    clusterLines = kindLines(previous.log, ['commit', 'handoff']);
  }
  let portalLines = [];
  if (portal && portal.detailsComplete) portalLines = portalLog(portal.tasks);
  else if ((retain.portal || retain.portalDetails) && previous) portalLines = kindLines(previous.log, ['portal']);
  const merged = mergeLog(clusterLines, portalLines, 20);
  if (commits) out.log = merged;
  else if (merged.length) out.log = merged;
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
    } else if (retain.portalDetails && previous && Array.isArray(previous.inputs)) {
      const kept = previous.inputs.find((item) => item && item.id === 'yibao-uploads');
      if (kept) inputs.push(kept);
    }
    out.inputs = inputs;
  } else if (retain.portal && previous) {
    if (previous.counts && typeof previous.counts === 'object' && !Array.isArray(previous.counts)) out.counts = previous.counts;
    if (previous.approvals && typeof previous.approvals === 'object' && !Array.isArray(previous.approvals)) out.approvals = previous.approvals;
    if (Array.isArray(previous.inputs)) out.inputs = previous.inputs;
  }
  if (retain.ledger && previous && previous.weeklyReport && typeof previous.weeklyReport === 'object' && !Array.isArray(previous.weeklyReport)) {
    out.weeklyReport = previous.weeklyReport;
  } else if (!retain.ledger) {
    const report = parseLedger(input.ledger);
    if (report) out.weeklyReport = report;
  }
  if (input.sources && typeof input.sources === 'object' && !Array.isArray(input.sources)) out.sources = input.sources;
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
    if (copy.sources && typeof copy.sources === 'object' && !Array.isArray(copy.sources)) {
      const sources = {};
      for (const key of Object.keys(copy.sources)) {
        const value = copy.sources[key];
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          const item = { ...value };
          delete item.at;
          sources[key] = item;
        } else {
          sources[key] = value;
        }
      }
      copy.sources = sources;
    }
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

function redact(text, token) {
  let out = String(text ?? '');
  const secret = String(token || '').trim();
  if (secret) out = out.split(secret).join('[redacted]');
  return out
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[A-Za-z0-9_]+/g, '$1[redacted]');
}

function snippet(text, token, max = 160) {
  const clean = redact(text, token).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function hrefOf(url) {
  return url instanceof URL ? url.href : String(url);
}

async function readBody(response) {
  if (response && typeof response.text === 'function') {
    try { return await response.text(); } catch (err) { return String(err && err.message || err); }
  }
  if (response && typeof response.json === 'function') {
    try { return JSON.stringify(await response.json()); } catch (err) { return String(err && err.message || err); }
  }
  return '';
}

function httpError(status, url, raw, token) {
  const error = new Error(status ? `http ${status}` : '网络错误');
  error.status = status || 0;
  error.url = hrefOf(url);
  error.snippet = snippet(raw, token);
  return error;
}

function failText(err) {
  if (err && err.status) return `HTTP ${err.status}`;
  return '网络错误';
}

async function getJson(fetchImpl, url, token, accept, log, source) {
  const href = hrefOf(url);
  const say = (line) => {
    if (typeof log === 'function') log(redact(line, token));
  };
  let response;
  try {
    response = await fetchImpl(url, { headers: headers(token, accept) });
  } catch (err) {
    const error = httpError(0, href, err && err.message, token);
    say(`${source} ${href} → 网络错误 ${error.snippet || '请求失败'}`);
    throw error;
  }
  const raw = await readBody(response);
  const status = Number(response && response.status) || 0;
  if (!response || !response.ok) {
    const error = httpError(status, href, raw, token);
    say(`${source} ${href} → ${status || '网络错误'}${error.snippet ? ` ${error.snippet}` : ''}`);
    throw error;
  }
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    say(`${source} ${href} → ${status || 200}`);
    return parsed;
  } catch {
    const error = httpError(status, href, raw, token);
    error.message = '响应不是 JSON';
    say(`${source} ${href} → ${status || 200} 响应不是 JSON${error.snippet ? ` ${error.snippet}` : ''}`);
    throw error;
  }
}

export async function loadCluster(fetchImpl, token, log) {
  const say = typeof log === 'function' ? (line) => log(redact(line, token)) : () => {};
  const root = `https://api.github.com/repos/${CLUSTER}`;
  let queue = null;
  let commits = null;
  let ledger = '';
  let queueFailed = false;
  let commitsFailed = false;
  let ledgerFailed = false;
  let queueError = '';
  let commitsError = '';
  let ledgerError = '';
  const queueUrl = `${root}/contents/queue`;
  try {
    const listing = await getJson(fetchImpl, queueUrl, token, 'application/vnd.github+json', say, 'ai-cluster');
    if (!Array.isArray(listing)) throw httpError(0, queueUrl, '队列目录不是数组', token);
    const files = [];
    for (const item of listing) {
      if (!item || item.type !== 'file' || !/^Q-\d{3,}-/.test(item.name)) continue;
      const fileUrl = `${root}/contents/queue/${encodeURIComponent(item.name)}`;
      const file = await getJson(fetchImpl, fileUrl, token, 'application/vnd.github+json', say, 'ai-cluster');
      files.push({ name: item.name, text: Buffer.from(String(file.content || '').replace(/\n/g, ''), 'base64').toString('utf8') });
    }
    queue = files;
    say(`ai-cluster 队列 ${files.length} 个文件 ${queueUrl}`);
  } catch (err) {
    queueFailed = true;
    queue = null;
    queueError = failText(err);
  }
  const listUrl = `${root}/commits?per_page=15`;
  try {
    const listed = await getJson(fetchImpl, listUrl, token, 'application/vnd.github+json', say, 'ai-cluster');
    if (!Array.isArray(listed)) throw httpError(0, listUrl, '提交列表不是数组', token);
    commits = [];
    for (const item of listed) {
      const detailUrl = `${root}/commits/${encodeURIComponent(item.sha)}`;
      const detail = await getJson(fetchImpl, detailUrl, token, 'application/vnd.github+json', say, 'ai-cluster');
      commits.push({
        sha: item.sha,
        message: detail.commit && detail.commit.message,
        date: detail.commit && detail.commit.author && detail.commit.author.date,
        files: Array.isArray(detail.files) ? detail.files.map((file) => ({ filename: file.filename, patch: file.patch || '' })) : [],
      });
    }
    say(`ai-cluster 提交 ${commits.length} 条 ${listUrl}`);
  } catch (err) {
    commitsFailed = true;
    commits = null;
    commitsError = failText(err);
  }
  const ledgerUrl = `${root}/contents/handoffs/WORKSHOP-LEDGER.md`;
  try {
    const file = await getJson(fetchImpl, ledgerUrl, token, 'application/vnd.github+json', say, 'ai-cluster');
    ledger = Buffer.from(String(file.content || '').replace(/\n/g, ''), 'base64').toString('utf8');
    say(`ai-cluster 台账已读 ${ledgerUrl}`);
  } catch (err) {
    ledgerFailed = true;
    ledger = '';
    ledgerError = failText(err);
  }
  const parts = [];
  if (queueFailed) parts.push(`队列失败 ${queueError}`);
  else parts.push(`队列 ${queue.length} 个文件`);
  if (commitsFailed) parts.push(`提交失败 ${commitsError}`);
  else parts.push(`提交 ${commits.length} 条`);
  if (ledgerFailed) parts.push(`台账失败 ${ledgerError}`);
  else parts.push('台账已读');
  const status = queueFailed || commitsFailed ? 'error' : 'ok';
  const message = redact(parts.join('，'), token);
  say(`ai-cluster 结果 ${status} ${message}`);
  return {
    ok: queue != null || commits != null,
    status,
    message,
    queue,
    commits,
    ledger,
    queueFailed,
    commitsFailed,
    ledgerFailed,
  };
}

export async function loadPortal(fetchImpl, token, log) {
  const say = typeof log === 'function' ? (line) => log(redact(line, token)) : () => {};
  const tasks = [];
  const seenIds = new Set();
  let before = null;
  let truncated = false;
  try {
    for (let page = 0; page < 20; page += 1) {
      const url = new URL(`${PORTAL}/portal/workshop`);
      if (before) url.searchParams.set('before', before);
      const body = await getJson(fetchImpl, url, token, 'application/json', say, 'portal');
      if (!body || body.ok !== true || !Array.isArray(body.tasks)) {
        throw httpError(200, url, body ? JSON.stringify(body) : '空响应', token);
      }
      let added = 0;
      for (const task of body.tasks) {
        const id = task && task.id != null ? String(task.id) : '';
        if (id && seenIds.has(id)) continue;
        if (id) seenIds.add(id);
        tasks.push(task);
        added += 1;
      }
      const next = (typeof body.before === 'string' || typeof body.before === 'number') && String(body.before)
        ? String(body.before)
        : '';
      if (!next || next === before || body.tasks.length === 0 || added === 0) break;
      if (page === 19) truncated = true;
      before = next;
    }
  } catch (err) {
    const message = redact(`列表失败 ${failText(err)}`, token);
    say(`portal 结果 error 任务 0 ${message}`);
    return { ok: false, status: 'error', message };
  }
  say(`portal 任务 ${tasks.length} 条 ${PORTAL}/portal/workshop`);
  let detailsComplete = tasks.length <= 60;
  let detailError = '';
  let detailOk = 0;
  if (!detailsComplete) detailError = '任务超过 60 条，未逐条拉详情';
  // Bounded parallel batches; stop launching new batches after a failed one.
  // A partial batch still goes through the existing last-good-detail fallback.
  for (let offset = 0; detailsComplete && offset < tasks.length; offset += 6) {
    const results = await Promise.all(tasks.slice(offset, offset + 6).map(async (summary) => {
      const detailUrl = `${PORTAL}/portal/workshop/${encodeURIComponent(summary.id)}`;
      try {
        const body = await getJson(fetchImpl, detailUrl, token, 'application/json', say, 'portal');
        if (!body || body.ok !== true || !body.task) throw httpError(200, detailUrl, body ? JSON.stringify(body) : '空响应', token);
        summary.media = body.task.media;
        summary.status_log = body.task.status_log;
        if (body.task.updated_at) summary.updated_at = body.task.updated_at;
        return null;
      } catch (err) {
        return failText(err);
      }
    }));
    detailOk += results.filter(result => result === null).length;
    detailError = results.find(result => result !== null) || '';
    detailsComplete = !detailError;
  }
  const message = redact(`${detailsComplete
    ? `任务 ${tasks.length} 条，详情 ${detailOk} 条`
    : `任务 ${tasks.length} 条，详情未齐 ${detailError}`}${truncated ? '，分页在 20 页处截断' : ''}`, token);
  say(`portal 结果 ok ${message}`);
  return { ok: true, status: 'ok', message, portal: { tasks, detailsComplete } };
}

function parsePrevious(text) {
  if (!text || !String(text).trim()) return null;
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* 旧文件坏了就当没有 */ }
  return null;
}

function hasPayload(obj) {
  if (!obj) return false;
  return ['counts', 'approvals', 'inputs', 'agents', 'coordinator', 'events', 'calendar', 'log', 'weeklyReport', 'weekStart']
    .some((key) => obj[key] != null);
}

export async function run(env, io) {
  const clusterToken = String(env.AI_CLUSTER_READ_TOKEN || '').trim();
  const portalToken = String(env.GONGFANG_REVIEW_ADMIN_TOKEN || '').trim();
  const say = (line) => {
    if (typeof io.log === 'function') io.log(redact(redact(line, clusterToken), portalToken));
  };
  if (!clusterToken && !portalToken) {
    say('未配置 AI_CLUSTER_READ_TOKEN 与 GONGFANG_REVIEW_ADMIN_TOKEN，不写入投影。');
    return { wrote: false, reason: 'no-secrets' };
  }
  const now = io.now ? io.now() : new Date();
  const at = now.toISOString();
  let previousText = '';
  try { previousText = await io.readFile(io.file); } catch { previousText = ''; }
  const previous = parsePrevious(previousText);
  const cluster = clusterToken
    ? await loadCluster(io.fetch, clusterToken, say)
    : {
      ok: false,
      status: 'error',
      message: '未配置 AI_CLUSTER_READ_TOKEN',
      queue: null,
      commits: null,
      ledger: '',
      queueFailed: true,
      commitsFailed: true,
      ledgerFailed: true,
    };
  if (!clusterToken) say(`ai-cluster 未配置 AI_CLUSTER_READ_TOKEN，跳过 https://api.github.com/repos/${CLUSTER}`);
  const portal = portalToken
    ? await loadPortal(io.fetch, portalToken, say)
    : { ok: false, status: 'error', message: '未配置 GONGFANG_REVIEW_ADMIN_TOKEN' };
  if (!portalToken) say(`portal 未配置 GONGFANG_REVIEW_ADMIN_TOKEN，跳过 ${PORTAL}/portal/workshop`);
  const retain = {
    queue: Boolean(cluster.queueFailed),
    commits: Boolean(cluster.commitsFailed),
    ledger: Boolean(cluster.ledgerFailed),
    portal: !portal.ok,
    portalDetails: Boolean(portal.ok && portal.portal && !portal.portal.detailsComplete),
  };
  if (retain.queue && previous && (previous.agents || previous.coordinator)) say('ai-cluster 队列失败，保留上次的智能体与总协调');
  if (retain.commits && previous && (previous.events || previous.calendar || kindLines(previous.log, ['commit', 'handoff']).length)) {
    say('ai-cluster 提交失败，保留上次的事件、周历和提交日志');
  }
  if (retain.ledger && previous && previous.weeklyReport) say('ai-cluster 台账失败，保留上次的周报');
  if (retain.portal && previous && (previous.counts || previous.approvals || previous.inputs || kindLines(previous.log, ['portal']).length)) {
    say('portal 读取失败，保留上次的计数、审批、输入和门户日志');
  }
  if (retain.portalDetails && previous && (previous.inputs || kindLines(previous.log, ['portal']).length)) {
    say('portal 详情未齐，保留上次的上传数和门户日志');
  }
  const sources = {
    'ai-cluster': { status: cluster.status || (cluster.ok ? 'ok' : 'error'), message: cluster.message || (cluster.ok ? '已读' : '读取失败'), at },
    portal: { status: portal.ok ? 'ok' : 'error', message: portal.message || (portal.ok ? '已读' : '读取失败'), at },
  };
  const next = buildProjection({
    now,
    queue: cluster.queueFailed ? null : cluster.queue,
    commits: cluster.commitsFailed ? null : cluster.commits,
    ledger: cluster.ledger,
    portal: portal.ok ? portal.portal : null,
    previous,
    retain,
    sources,
  });
  if (!next || !hasPayload(next)) {
    say('数据源都没有读到，不写入投影。');
    return { wrote: false, reason: 'sources-failed' };
  }
  if (!projectionChanged(previousText, next)) {
    say('投影内容无变化，不提交。');
    return { wrote: false, reason: 'unchanged' };
  }
  await io.writeFile(io.file, serialize(next));
  say('已写入投影。');
  return { wrote: true, sources };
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
    const text = redact(redact(String(err && err.message || err), process.env.AI_CLUSTER_READ_TOKEN), process.env.GONGFANG_REVIEW_ADMIN_TOKEN);
    console.error(text);
    process.exit(1);
  });
}

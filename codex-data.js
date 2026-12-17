'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { pathToFileURL } = require('node:url');
const { tr } = require('./i18n');

const WEEK = 7 * 24 * 60 * 60 * 1000;
const QUOTA_SKEW_MS = 2000;
const META_LIMIT = 4 * 1024 * 1024;
const TAIL_LIMIT = 32 * 1024 * 1024;
const BLOCK = 256 * 1024;
const LF = 10;

function userKey(userId, accountId) {
  if (!userId || !accountId) return null;
  return createHash('sha256').update(`${userId}\0${accountId}`).digest('hex').slice(0, 16);
}

function readBlock(fd, position, length) {
  const data = Buffer.allocUnsafe(length);
  for (let n = 0; n < length;) {
    const count = fs.readSync(fd, data, n, length - n, position + n);
    if (!count) throw new Error('Rollout shortened while reading');
    n += count;
  }
  return data;
}

function parseLine(line) {
  try { return JSON.parse(line); } catch { return null; }
}

function readMeta(fd, size) {
  const parts = [];
  const end = Math.min(size, META_LIMIT);
  for (let pos = 0; pos < end; pos += BLOCK) {
    const block = readBlock(fd, pos, Math.min(BLOCK, end - pos));
    const lf = block.indexOf(LF);
    if (lf < 0) {
      parts.push(block);
      continue;
    }
    parts.push(block.subarray(0, lf));
    const row = parseLine(Buffer.concat(parts));
    const meta = row?.type === 'session_meta' ? row.payload : null;
    return { threadId: meta?.id ?? null, cwd: meta?.cwd ?? null, end: pos + lf + 1 };
  }
  return { threadId: null, cwd: null, end: 0 };
}

// Yield [line bytes, byte position] newest first. Assemble split UTF-8 and long
// lines once, without repeatedly copying the suffix as we walk across blocks.
function* reverseLines(fd, start, end, needle) {
  let pieces = [];
  function join(left) {
    if (!pieces.length) return left;
    pieces.push(left);
    const line = Buffer.concat(pieces.reverse());
    pieces = [];
    return line;
  }
  while (end > start) {
    const pos = Math.max(start, end - BLOCK);
    const block = readBlock(fd, pos, end - pos);
    const first = block.indexOf(LF);
    if (first < 0) {
      pieces.push(block);
    } else {
      // The two edges can split a marker. Only prefilter whole interior lines.
      let right = block.lastIndexOf(LF);
      yield [join(block.subarray(right + 1)), pos + right + 1];
      if (right > first && block.includes(needle)) {
        while (right > first) {
          const lf = block.lastIndexOf(LF, right - 1);
          yield [block.subarray(lf + 1, right), pos + lf + 1];
          right = lf;
        }
      }
      if (first) pieces.push(block.subarray(0, first));
    }
    end = pos;
  }
  if (pieces.length) yield [join(Buffer.alloc(0)), start];
}

function windowInfo(win) {
  if (!win || !Number.isFinite(win.used_percent)) return null;
  return {
    used: Math.min(100, Math.max(0, win.used_percent)),
    windowMin: win.window_minutes,
    resetsAt: Number.isFinite(win.resets_at) ? win.resets_at * 1000 : null,
  };
}

function saveQuota(delta, threadId, limits, at) {
  if (!limits || typeof limits !== 'object' || !Number.isFinite(at)) return;
  const limitId = limits.limit_id ?? null;
  const key = limitId === 'codex' || limitId === null ? 'preferred' : 'fallback';
  if (delta[key]?.at >= at) return;
  delta[key] = {
    at, threadId, limitId,
    plan: limits.plan_type ?? null,
    primary: windowInfo(limits.primary),
    secondary: windowInfo(limits.secondary),
    reachedType: limits.rate_limit_reached_type ?? null,
    spendControlReached: limits.spend_control_reached === true,
  };
}

function startedAt(value, timestamp) {
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value)) value = Number(value);
  if (Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : timestamp;
}

const EVENT = Buffer.from('"event_msg"');
const EVENT_TYPE = /"type"\s*:\s*"(token_count|task_started|task_complete|turn_aborted)"/;

function readEvents(fd, state, start, size) {
  let trailing = true;
  const delta = {};
  for (const [line, pos] of reverseLines(fd, start, size, EVENT)) {
    if (trailing) {
      // Everything after the final LF is uncommitted, even if valid JSON.
      state.offset = pos;
      trailing = false;
      continue;
    }
    if (state.cut && pos === start) continue;
    if (!line.includes(EVENT)) continue;
    const text = line.toString('utf8');
    if (!EVENT_TYPE.test(text)) continue;
    const row = parseLine(text);
    if (row?.type !== 'event_msg') continue;
    const p = row.payload;
    const at = Date.parse(row.timestamp);
    if (p?.type === 'token_count') {
      saveQuota(delta, state.meta.threadId, p.rate_limits, at);
    } else if (!delta.task && (p?.type === 'task_started' ||
                              p?.type === 'task_complete' || p?.type === 'turn_aborted')) {
      delta.task = { type: p.type, startedAt: startedAt(p.started_at, at) };
    }
  }
  // A single unfinished line may span the entire tail budget. Its prefix
  // stays unknown until we see an LF, including across subsequent appends.
  state.cut = state.cut && state.offset === start;
  if (delta.task) state.task = delta.task;
  for (const key of ['preferred', 'fallback']) {
    if (delta[key] && (!state[key] || delta[key].at >= state[key].at)) state[key] = delta[key];
  }
}

function readSession(file, stat, prev) {
  const { dev, ino, size, mtimeMs, ctimeMs } = stat;
  if (prev && prev.dev === dev && prev.ino === ino) {
    if (prev.size === size && prev.mtimeMs === mtimeMs && prev.ctimeMs === ctimeMs) return prev;
    if (size <= prev.size) prev = null;
  } else {
    prev = null;
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const current = fs.fstatSync(fd);
    if (current.dev !== dev || current.ino !== ino || current.size < size || !current.isFile()) {
      throw new Error('Rollout changed while opening');
    }
    const needMeta = !prev || (!prev.meta.end && prev.size < META_LIMIT);
    const meta = needMeta ? readMeta(fd, size) : prev.meta;
    const start = Math.max(meta.end, prev?.offset ?? size - TAIL_LIMIT);
    const cut = prev ? prev.cut : start > meta.end;
    const state = { ...prev, dev, ino, size, mtimeMs, ctimeMs, meta, offset: start, cut };
    if (start < size) readEvents(fd, state, start, size);
    return state;
  } finally {
    fs.closeSync(fd);
  }
}

function sessionFiles(dir, visit, onError) {
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) sessionFiles(file, visit, onError);
      else if (/^rollout-.*\.jsonl$/.test(entry.name)) {
        if (entry.isFile()) visit(file);
        else onError();
      }
    }
  } catch {
    onError();
  }
}

function stateFile(home) {
  let latest = -1;
  let file;
  for (const entry of fs.readdirSync(home, { withFileTypes: true })) {
    const match = /^state_(\d+)\.sqlite$/.exec(entry.name);
    if (match && entry.isFile() && Number(match[1]) > latest) {
      latest = Number(match[1]);
      file = path.join(home, entry.name);
    }
  }
  if (!file) return null;
  // A regular read-only connection can create -wal/-shm on a closed WAL
  // database. immutable avoids this, but must never hide live WAL commits.
  const uri = pathToFileURL(file).href;
  const wal = fs.existsSync(file + '-wal');
  if (!wal && !fs.existsSync(file + '-journal')) return uri + '?immutable=1';
  if (wal && !fs.existsSync(file + '-shm')) return null;
  // On Unix even a read-only connection can otherwise update WAL read marks.
  return uri + '?mode=ro&readonly_shm=1';
}

function query(home, run, fallback) {
  try {
    const file = stateFile(home);
    if (!file) return fallback;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout=200');
      return run(db);
    } finally {
      db.close();
    }
  } catch {
    return fallback;
  }
}

const INJECTION_TAG = /<(\/?)(environment_context|user_instructions|INSTRUCTIONS|collaboration_mode|user_shell_command|turn_aborted|apps_instructions|skills_instructions|permissions instructions|system-reminder)(?:\s[^<>]*)?>/g;
const MESSAGE = Buffer.from('"message"');

function stripInjections(text) {
  const stack = [];
  const kept = [];
  let cursor = 0;
  for (const tag of text.matchAll(INJECTION_TAG)) {
    if (!tag[1]) {
      stack.push(tag);
    } else if (stack.at(-1)?.[2] === tag[2]) {
      const start = stack.pop().index;
      if (stack.length) continue;
      const before = text.slice(cursor, start);
      // Discard blank separators between adjacent injected blocks only.
      if (before.trim()) kept.push(before);
      cursor = tag.index + tag[0].length;
    }
  }
  kept.push(text.slice(cursor));
  return kept.join('').trim();
}

function messageText(line, maxChars) {
  if (!line.includes(MESSAGE)) return null;
  const row = parseLine(line);
  const p = row?.payload;
  if (row?.type !== 'response_item' || p?.type !== 'message' ||
      (p.role !== 'user' && p.role !== 'assistant') || !Array.isArray(p.content)) return null;
  const parts = p.content.filter(c => (c?.type === 'input_text' || c?.type === 'output_text')
    && typeof c.text === 'string').map(c => c.text);
  let text = stripInjections(parts.join('\n'));
  if (!text) return null;
  if (text.length > maxChars) {
    // Stop at a Unicode code point boundary without expanding a multi-MB string.
    let end = 0;
    for (let n = 0; n < maxChars && end < text.length; n++) {
      end += text.codePointAt(end) > 0xffff ? 2 : 1;
    }
    text = text.slice(0, end);
  }
  return `### ${p.role === 'user' ? tr('用户') : tr('助手')}\n\n${text}`;
}

function readRelay(home, thread, maxMessages, maxChars) {
  if (!thread?.rollout_path || !(maxMessages > 0 && maxChars > 0)) return null;
  const root = fs.realpathSync(home);
  const candidate = path.resolve(home, thread.rollout_path);
  if (!candidate.startsWith(home + path.sep)) return null;
  const file = fs.realpathSync(candidate);
  if (!file.startsWith(root + path.sep) || !fs.statSync(file).isFile()) return null;
  const messages = [];
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    for (const [line] of reverseLines(fd, 0, fs.fstatSync(fd).size, MESSAGE)) {
      const message = messageText(line, maxChars);
      if (message) messages.push(message);
      if (messages.length >= maxMessages) break;
    }
  } finally {
    fs.closeSync(fd);
  }
  if (!messages.length) return null;
  return [
    `# ${thread.title || tr('对话接力')}`,
    tr('- 项目目录：{cwd}\n- 分支：{branch}', { cwd: thread.cwd || '—', branch: thread.git_branch || '—' }),
    ...messages.reverse(),
  ].join('\n\n');
}

function createCodexData({ codexHome } = {}) {
  const home = codexHome ? path.resolve(codexHome) : null;
  const cache = new Map();
  const titles = new Map();

  function sessionCandidates(minMtime) {
    const files = [];
    let complete = true;
    const onError = () => { complete = false; };
    const cutoff = Date.now() - WEEK;
    const seen = new Set();
    if (!home) return { files, complete: false };
    const dir = path.join(home, 'sessions');
    try {
      if (!fs.lstatSync(dir).isDirectory()) return { files, complete: false };
      sessionFiles(dir, file => {
        try {
          const stat = fs.statSync(file);
          // Retain recent entries even if a caller skips reading their contents.
          const recent = stat.mtimeMs >= cutoff;
          if (recent) seen.add(file);
          if (stat.mtimeMs >= minMtime) files.push({ file, stat, recent });
        } catch {
          onError();
        }
      }, onError);
    } catch {
      onError();
    }
    for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file);
    for (const [id, entry] of titles) if (entry.time < cutoff) titles.delete(id);
    return { files, complete };
  }

  function loadSession({ file, stat, recent }) {
    try {
      const state = readSession(file, stat, cache.get(file));
      if (recent) cache.set(file, state);
      return state;
    } catch {
      cache.delete(file);
      return null;
    }
  }

  function latestQuota({ sinceMs = 0 } = {}) {
    let preferred, fallback;
    // Within the recent set, use the event clock even if mtime lags it.
    // Explicit older cutoffs also allow a lookback beyond the cache horizon.
    const { files } = sessionCandidates(Math.min(sinceMs, Date.now() - WEEK));
    files.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    for (const candidate of files) {
      // Only a preferred event can rule out all remaining files, allowing for clock skew.
      if (preferred && candidate.stat.mtimeMs + QUOTA_SKEW_MS < preferred.at) break;
      const state = loadSession(candidate);
      if (!state) continue;
      if (state.preferred?.at >= sinceMs && (!preferred || state.preferred.at > preferred.at)) {
        preferred = state.preferred;
      }
      if (state.fallback?.at >= sinceMs && (!fallback || state.fallback.at > fallback.at)) {
        fallback = state.fallback;
      }
    }
    const latest = preferred ?? fallback;
    return latest ? structuredClone(latest) : null;
  }

  function activeTasks({ sinceMs = 0 } = {}) {
    const result = sessionCandidates(sinceMs);
    const tasks = [];
    let lastActivityAt = null;
    for (const candidate of result.files) {
      const state = loadSession(candidate);
      if (!state?.task) result.complete = false;
      if (!state) continue;
      const lastWrite = Math.trunc(state.mtimeMs);
      lastActivityAt = Math.max(lastActivityAt ?? 0, lastWrite);
      if (state.task?.type !== 'task_started') continue;
      const { threadId, cwd } = state.meta;
      if (!threadId || !Number.isFinite(state.task.startedAt)) {
        result.complete = false;
        continue;
      }
      tasks.push({ threadId, title: null, cwd, startedAt: state.task.startedAt, lastWrite });
    }
    const missing = [...new Set(tasks.map(t => t.threadId).filter(id => !titles.has(id)))];
    if (missing.length) {
      query(home, db => {
        const stmt = db.prepare('SELECT title FROM threads WHERE id = ?');
        for (const id of missing) {
          const row = stmt.get(id);
          if (row?.title) titles.set(id, { title: row.title, time: Date.now() });
        }
      });
    }
    for (const task of tasks) task.title = titles.get(task.threadId)?.title ?? null;
    tasks.sort((a, b) => b.lastWrite - a.lastWrite);
    return { tasks, lastActivityAt, complete: result.complete };
  }

  function searchThreads(q = '', { limit = 50, offset = 0 } = {}) {
    return query(home, db => {
      const pattern = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
      const fields = ['title', 'first_user_message', 'cwd', 'git_branch'];
      const filter = fields.map(f => `${f} LIKE ? ESCAPE '\\'`).join(' OR ');
      const rows = db.prepare(`
        SELECT id, title, cwd, git_branch AS branch, updated_at_ms AS updatedAt,
               creator_user_id, creator_account_id
        FROM threads WHERE archived = 0 ${q ? 'AND (' + filter + ')' : ''}
        ORDER BY updated_at_ms DESC, id LIMIT ? OFFSET ?
      `).all(...(q ? fields.map(() => pattern) : []), limit, offset);
      return rows.map(({ creator_user_id, creator_account_id, ...row }) => ({
        ...row, uk: userKey(creator_user_id, creator_account_id),
      }));
    }, []);
  }

  function relayText(threadId, { maxMessages = 8, maxCharsPerMessage = 1500 } = {}) {
    const thread = query(home, db => db.prepare(
      'SELECT title, cwd, git_branch, rollout_path FROM threads WHERE id = ?'
    ).get(threadId), null);
    try {
      return readRelay(home, thread, maxMessages, maxCharsPerMessage);
    } catch {
      return null;
    }
  }

  function usageByProject({ sinceMs = 0, includeArchived = false } = {}) {
    return query(home, db => {
      const rows = db.prepare(`
        SELECT cwd, creator_user_id, creator_account_id, sum(coalesce(tokens_used, 0)) AS tokens
        FROM threads WHERE updated_at_ms >= ? ${includeArchived ? '' : 'AND archived = 0'}
        GROUP BY cwd, creator_user_id, creator_account_id
      `).all(sinceMs);
      const projects = new Map();
      for (const row of rows) {
        const key = userKey(row.creator_user_id, row.creator_account_id) ?? 'other';
        const project = projects.get(row.cwd) ?? { cwd: row.cwd, total: 0, byUk: {} };
        project.total += row.tokens;
        project.byUk[key] = (project.byUk[key] ?? 0) + row.tokens;
        projects.set(row.cwd, project);
      }
      return [...projects.values()].sort((a, b) => b.total - a.total);
    }, []);
  }

  return { latestQuota, activeTasks, searchThreads, relayText, usageByProject };
}

module.exports = { createCodexData, userKey };

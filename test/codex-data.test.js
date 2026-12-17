'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { performance } = require('node:perf_hooks');
const { createCodexData, userKey } = require('../codex-data.js');

const MiB = 1024 * 1024;
const week = 7 * 86400000;
const base = Math.floor(Date.now() / 1000) * 1000 - 60000;
const iso = ms => new Date(ms).toISOString();
const line = row => JSON.stringify(row) + '\n';

function meta(id, extra) {
  return line({ timestamp: iso(base), type: 'session_meta', payload: { id, cwd: '/demo/' + id, ...extra } });
}

function event(type, at = base, extra) {
  return line({ timestamp: iso(at), type: 'event_msg', payload: { type, ...extra } });
}

function quota(at, limits = {}) {
  return event('token_count', at, { rate_limits: {
    limit_id: 'codex', plan_type: 'team',
    primary: { used_percent: 42.5, window_minutes: 300, resets_at: 1799999999 },
    secondary: null, ...limits,
  } });
}

function message(role, text, extra = []) {
  const type = role === 'assistant' ? 'output_text' : 'input_text';
  return line({ type: 'response_item', payload: { type: 'message', role, content: [{ type, text }, ...extra] } });
}

// Keep all fake homes, including the sibling used for the escape test, under test/.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(__dirname, 'fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const dir = path.join(home, 'sessions', '2026', '01', '02');
  fs.mkdirSync(dir, { recursive: true });
  function session(id, rows, extra) {
    const file = path.join(dir, 'rollout-' + id + '.jsonl');
    fs.writeFileSync(file, meta(id, extra) + rows);
    return file;
  }
  return { root, home, dir, session, cd: createCodexData({ codexHome: home }) };
}

function setMtime(file, ms) {
  const time = new Date(ms);
  fs.utimesSync(file, time, time);
}

function trackOpens(t) {
  const open = t.mock.method(fs, 'openSync');
  return () => open.mock.calls.map(call => call.arguments[0]);
}

function database(home, version = 10) {
  const db = new DatabaseSync(path.join(home, `state_${version}.sqlite`));
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE threads (
      id TEXT PRIMARY KEY, title TEXT, cwd TEXT, git_branch TEXT, updated_at_ms INTEGER,
      tokens_used INTEGER, archived INTEGER, rollout_path TEXT, creator_user_id TEXT,
      creator_account_id TEXT, first_user_message TEXT
    );
  `);
  return db;
}

function insert(db, id, { title = id, cwd = '/demo', branch = 'main', updated = base,
  tokens = 1, archived = 0, file = null, user = 'u', account = 'a', first = '' } = {}) {
  db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, title, cwd, branch, updated, tokens, archived, file, user, account, first);
}

test('userKey 使用 UTF-8、NUL 分隔和前 16 位小写 hex，缺任一身份返回 null', () => {
  assert.equal(userKey('用户', '工作区'), 'ce8a1e361a7ca917');
  assert.notEqual(userKey('ab', 'c'), userKey('a', 'bc'));
  for (const missing of [null, undefined, '']) {
    assert.equal(userKey(missing, 'a'), null);
    assert.equal(userKey('u', missing), null);
  }
});

test('额度跨文件优先 codex 或无 limit_id，按事件时间做包含边界的过滤', t => {
  const { session, cd } = fixture(t);
  session('one', quota(base, { limit_id: undefined }) +
    quota(base + 100, { rate_limit_reached_type: 'weekly', spend_control_reached: true }) +
    quota(base + 200, { limit_id: 'other' }));
  session('two', quota(base + 300, { limit_id: 'tool' }));
  const latest = cd.latestQuota({ sinceMs: base + 100 });
  assert.deepEqual(latest, {
    at: base + 100, threadId: 'one', limitId: 'codex', plan: 'team',
    primary: { used: 42.5, windowMin: 300, resetsAt: 1799999999000 },
    secondary: null, reachedType: 'weekly', spendControlReached: true,
  });
  assert.equal(cd.latestQuota({ sinceMs: base + 101 }).limitId, 'tool');
  assert.equal(cd.latestQuota({ sinceMs: base + 301 }), null);
  latest.primary.used = 90;
  assert.equal(cd.latestQuota({ sinceMs: 0 }).primary.used, 42.5);
});

test('缺省 limit_id 与 codex 同优先级，窗口可空，按 window_minutes 保留原位置', t => {
  const { session, cd } = fixture(t);
  const file = session('windows', quota(base) + quota(base + 1, {
    limit_id: undefined, primary: null, secondary: { used_percent: 120, window_minutes: 300, resets_at: null },
  }) + quota(base + 2, { limit_id: 'not-codex' }));
  assert.deepEqual(cd.latestQuota(), {
    at: base + 1, threadId: 'windows', limitId: null, plan: 'team', primary: null,
    secondary: { used: 100, windowMin: 300, resetsAt: null }, reachedType: null, spendControlReached: false,
  });
  fs.appendFileSync(file, quota(base + 3, {
    primary: { used_percent: -1, window_minutes: 10080, resets_at: 1800000000 },
  }));
  assert.deepEqual(cd.latestQuota().primary, { used: 0, windowMin: 10080, resetsAt: 1800000000000 });
  fs.appendFileSync(file, quota(base + 4, { primary: null, secondary: null }));
  assert.equal(cd.latestQuota().primary, null);
  assert.equal(cd.latestQuota().secondary, null);
});

test('额度遇到乱序取最新 timestamp，同一毫秒取文件内最后一条', t => {
  const { session, cd } = fixture(t);
  const file = session('order', quota(base, { plan_type: 'first' }) +
    quota(base, { plan_type: 'second' }) + quota(base - 1));
  assert.equal(cd.latestQuota().plan, 'second');
  fs.appendFileSync(file, quota(base, { plan_type: 'third' }) + quota(base - 2));
  assert.equal(cd.latestQuota().plan, 'third');
});

test('近期会话的 mtime 早于截止值时，额度仍按事件时间筛选，任务按 mtime 筛选', t => {
  const { cd, session } = fixture(t);
  const file = session('time', event('task_started') + quota(base + 5));
  fs.utimesSync(file, base / 1000, base / 1000);
  assert.equal(cd.latestQuota({ sinceMs: base + 5 })?.at, base + 5);
  assert.equal(cd.latestQuota({ sinceMs: base + 6 }), null);
  assert.deepEqual(cd.activeTasks({ sinceMs: base + 5 }), { tasks: [], lastActivityAt: null, complete: true });
});

test('额度冷读只打开最新文件，任务仍检查被跳过的会话并复用最新文件', t => {
  const { cd, session } = fixture(t);
  const older = session('a-old', event('task_started', base - 5000) + quota(base - 5000));
  const newest = session('z-new', event('task_complete') + quota(base));
  setMtime(older, base - 5000);
  setMtime(newest, base + 1000);
  const opened = trackOpens(t);
  const opts = { sinceMs: base - week };
  assert.equal(cd.latestQuota(opts).threadId, 'z-new');
  assert.deepEqual(opened(), [newest]);
  const status = cd.activeTasks(opts);
  assert.equal(status.complete, true);
  assert.deepEqual(status.tasks.map(task => task.threadId), ['a-old']);
  assert.deepEqual(opened(), [newest, older]);
});

test('最新文件只有 fallback 时继续找缺省 ID，找到后才可跳过更旧文件', t => {
  const { cd, session } = fixture(t);
  const newest = session('z-new', quota(base, { limit_id: 'tool' }));
  const preferred = session('b-preferred', quota(base - 5000, { limit_id: undefined }));
  const oldest = session('a-old', quota(base - 10000));
  setMtime(newest, base);
  setMtime(preferred, base - 5000);
  setMtime(oldest, base - 10000);
  const opened = trackOpens(t);
  assert.equal(cd.latestQuota({ sinceMs: base - 10000 }).threadId, 'b-preferred');
  assert.deepEqual(opened(), [newest, preferred]);
  assert.equal(cd.latestQuota({ sinceMs: base - 4999 }).limitId, 'tool');
  assert.deepEqual(opened(), [newest, preferred, oldest]);
});

test('额度按已找到的事件时间判断，保留 2 秒时差且包含边界', t => {
  const { cd, session } = fixture(t);
  const newest = session('new', quota(base));
  const delayed = session('delayed', quota(base + 2000));
  const skewed = session('skewed', quota(base + 2500));
  const boundary = session('boundary', quota(base + 500));
  const older = session('older', quota(base));
  setMtime(newest, base + 10000);
  setMtime(delayed, base + 3000);
  setMtime(skewed, base + 1000);
  setMtime(boundary, base + 500);
  setMtime(older, base);
  const opened = trackOpens(t);
  assert.equal(cd.latestQuota({ sinceMs: base }).threadId, 'skewed');
  assert.deepEqual(opened(), [newest, delayed, skewed, boundary]);
});

test('额度提前停止仍保留 7 天内的任务缓存，超过 7 天即使未读也淘汰', t => {
  const { cd, session } = fixture(t);
  const at = base - 10000;
  const older = session('old', event('task_started', at) + quota(at));
  const newest = session('new', event('task_complete') + quota(base));
  setMtime(older, at);
  setMtime(newest, base);
  const opts = { sinceMs: at };
  assert.equal(cd.activeTasks(opts).tasks.length, 1);
  const opened = trackOpens(t);
  let now = at + week;
  t.mock.method(Date, 'now', () => now);
  assert.equal(cd.latestQuota(opts).at, base);
  assert.equal(cd.activeTasks(opts).tasks.length, 1);
  assert.deepEqual(opened(), []);
  now++;
  assert.equal(cd.latestQuota(opts).at, base);
  assert.deepEqual(opened(), []);
  assert.equal(cd.activeTasks(opts).tasks.length, 1);
  assert.deepEqual(opened(), [older]);
});

test('共享缓存只读追加字节，半行（含 UTF-8 断点）补齐并换行后才生效', t => {
  const { session, cd } = fixture(t);
  const file = session('append', quota(base) + event('task_started'));
  const size = fs.statSync(file).size;
  assert.equal(cd.latestQuota().at, base);
  const original = fs.readSync;
  const reads = [];
  t.mock.method(fs, 'readSync', function (fd, buffer, offset, length, pos) {
    reads.push([pos, length]);
    return original(fd, buffer, offset, length, pos);
  });
  assert.equal(cd.activeTasks().tasks.length, 1);
  assert.deepEqual(reads, []);
  const appended = event('task_complete', base + 1) + quota(base + 1);
  const partial = Buffer.from(quota(base + 2, { plan_type: '团队' }));
  const split = partial.indexOf('团') + 1;
  fs.appendFileSync(file, appended);
  fs.appendFileSync(file, partial.subarray(0, split));
  assert.deepEqual(cd.activeTasks().tasks, []);
  assert.equal(cd.latestQuota().at, base + 1);
  assert.deepEqual(reads, [[size, Buffer.byteLength(appended) + split]]);
  fs.appendFileSync(file, partial.subarray(split, -1));
  assert.equal(cd.latestQuota().at, base + 1);
  fs.appendFileSync(file, '\n');
  assert.equal(cd.latestQuota().plan, '团队');
  assert.equal(reads.at(-1)[0], size + Buffer.byteLength(appended));
});

test('同 ino 截断重写和更大文件换 ino 都重建缓存，旧额度与任务不残留', t => {
  const { session, dir, cd } = fixture(t);
  const file = session('a', event('task_started') + quota(base + 500) + 'x'.repeat(2000));
  const first = fs.statSync(file);
  assert.equal(cd.activeTasks().tasks[0].threadId, 'a');
  assert.equal(cd.latestQuota().at, base + 500);
  fs.writeFileSync(file, meta('b') + event('turn_aborted') + quota(base + 20, { limit_id: 'other' }));
  assert.equal(fs.statSync(file).ino, first.ino);
  assert.deepEqual(cd.activeTasks().tasks, []);
  assert.equal(cd.latestQuota().threadId, 'b');
  const next = path.join(dir, 'replacement');
  fs.writeFileSync(next, meta('c') + event('task_started') + message('user', 'z'.repeat(1000)));
  fs.renameSync(next, file);
  assert.notEqual(fs.statSync(file).ino, first.ino);
  assert.equal(cd.latestQuota(), null);
  assert.equal(cd.activeTasks().tasks[0].threadId, 'c');
});

test('多会话仅用 mtime 筛选，按最后任务事件判定，完成后仍能跟踪 lastActivityAt', t => {
  const { session, cd } = fixture(t);
  const a = session('a', event('task_started', base, { started_at: base / 1000 }));
  const b = session('b', event('task_complete') + event('task_started', base + 1, { started_at: base + 1 }));
  const old = session('old', event('task_started', base + 30000));
  for (const [file, delta] of [[a, 10], [b, 20], [old, 0]]) {
    fs.utimesSync(file, base / 1000, base / 1000 + delta);
  }
  const opts = { sinceMs: base + 10000 };
  assert.deepEqual(cd.activeTasks(opts), {
    tasks: [
      { threadId: 'b', title: null, cwd: '/demo/b', startedAt: base + 1, lastWrite: base + 20000 },
      { threadId: 'a', title: null, cwd: '/demo/a', startedAt: base, lastWrite: base + 10000 },
    ], lastActivityAt: base + 20000, complete: true,
  });
  fs.appendFileSync(a, event('task_complete', base + 20001));
  assert.deepEqual(cd.activeTasks(opts).tasks.map(t => t.threadId), ['b']);
  fs.appendFileSync(b, event('turn_aborted', base + 20002));
  const last = Math.trunc(Math.max(fs.statSync(a).mtimeMs, fs.statSync(b).mtimeMs));
  assert.deepEqual(cd.activeTasks(opts), { tasks: [], lastActivityAt: last, complete: true });
  assert.deepEqual(cd.activeTasks({ sinceMs: last + 1 }), { tasks: [], lastActivityAt: null, complete: true });
});

test('大首行、跨多个块的长事件、坏行及正文里的转义事件', t => {
  const { cd, session } = fixture(t);
  const file = session('big', event('task_started') + quota(base, { padding: '文'.repeat(MiB) }) +
    '{"type":"event_msg","payload":{"type":"token_count"}\n' +
    message('user', '{"type":"token_count","rate_limits":{"limit_id":"codex"}}') +
    event('agent_message', base + 10, { text: '{"type":"task_complete"}' }),
    { padding: 'a'.repeat(3 * MiB) });
  assert.equal(cd.latestQuota().threadId, 'big');
  assert.equal(cd.activeTasks().tasks[0].cwd, '/demo/big');
  fs.appendFileSync(file, quota(base + 10).replace(/":/g, '" : '));
  assert.equal(cd.latestQuota().at, base + 10);
  fs.writeFileSync(file, meta('only-text') +
    event('agent_message', base, { text: '{"type":"token_count"}', rate_limits: { limit_id: 'codex' } }));
  assert.equal(cd.latestQuota(), null);
});

test('32 MiB 之外的事件不作判据，出现新的完整任务事件后恢复 complete', t => {
  const { session, cd } = fixture(t);
  const file = session('cut', event('task_started') + quota(base));
  const block = message('assistant', 'X'.repeat(MiB));
  for (let i = 0; i < 33; i++) fs.appendFileSync(file, block);
  fs.appendFileSync(file, quota(base + 1, { limit_id: 'other' }));
  assert.equal(cd.latestQuota().limitId, 'other');
  assert.equal(cd.activeTasks().complete, false);
  fs.appendFileSync(file, event('task_complete', base + 2));
  assert.equal(cd.activeTasks().complete, true);
  assert.deepEqual(cd.activeTasks().tasks, []);
});

test('首行超过 4 MiB 时不越界读取元数据，缺身份的活跃任务报告未知', t => {
  const { cd, session } = fixture(t);
  const file = session('huge', event('task_started'), { padding: 'm'.repeat(4 * MiB) });
  const original = fs.readSync;
  const reads = [];
  t.mock.method(fs, 'readSync', (fd, buf, off, len, pos) => {
    reads.push([pos, len]);
    return original(fd, buf, off, len, pos);
  });
  const result = cd.activeTasks();
  assert.equal(result.complete, false);
  assert.deepEqual(result.tasks, []);
  reads.length = 0;
  const offset = fs.statSync(file).size;
  fs.appendFileSync(file, event('turn_aborted'));
  assert.equal(cd.activeTasks().complete, true);
  assert.equal(reads[0][0], offset);
});

test('单个会话读失败不掩盖其他任务，恢复后可重新读到', t => {
  const { session, cd } = fixture(t);
  session('ok', event('task_started'));
  const file = session('bad', event('task_started'));
  const orig = fs.openSync;
  const mocked = t.mock.method(fs, 'openSync', (name, ...args) => {
    if (name === file) throw new Error('simulated read error');
    return orig(name, ...args);
  });
  const result = cd.activeTasks();
  assert.equal(result.complete, false);
  assert.deepEqual(result.tasks.map(x => x.threadId), ['ok']);
  mocked.mock.restore();
  assert.equal(cd.activeTasks().tasks.length, 2);
  assert.equal(cd.activeTasks().complete, true);
});

test('超出 7 天的文件不留在缓存内，mtime 早于任务截止时间时不读正文', t => {
  const { cd, session } = fixture(t);
  const file = session('older', event('task_started'));
  assert.equal(cd.activeTasks().tasks.length, 1);
  const old = new Date(base - 8 * 86400000);
  fs.utimesSync(file, old, old);
  const spy = t.mock.method(fs, 'readSync');
  assert.equal(cd.activeTasks({ sinceMs: base }).tasks.length, 0);
  assert.equal(spy.mock.callCount(), 0);
  for (let i = 0; i < 2; i++) {
    spy.mock.resetCalls();
    assert.equal(cd.activeTasks({ sinceMs: 0 }).tasks.length, 1);
    assert.ok(spy.mock.callCount() > 0);
  }
});

test('SQLite 选版本号最大的库，搜索转义 %、_ 和反斜杠，排除归档，支持分页', t => {
  const { home, cd } = fixture(t);
  const older = database(home, 9);
  insert(older, 'wrong');
  older.close();
  const db = database(home);
  insert(db, 'title', { title: '进度 100%', updated: base + 30 });
  insert(db, 'first', { first: 'a_b', updated: base + 20, user: null });
  insert(db, 'cwd', { cwd: '/repo/唯一', updated: base + 10 });
  insert(db, 'branch', { branch: 'fix/alpha\\beta' });
  insert(db, 'archived', { title: '100% a_b', updated: base + 40, archived: 1 });
  db.close();
  const before = fs.readdirSync(home);
  assert.deepEqual(cd.searchThreads('%'), [{
    id: 'title', title: '进度 100%', cwd: '/demo', branch: 'main',
    updatedAt: base + 30, uk: userKey('u', 'a'),
  }]);
  assert.deepEqual(cd.searchThreads('_').map(r => r.id), ['first']);
  assert.equal(cd.searchThreads('a_b')[0].uk, null);
  assert.equal(cd.searchThreads('唯一')[0].id, 'cwd');
  assert.equal(cd.searchThreads('alpha\\beta')[0].id, 'branch');
  assert.deepEqual(cd.searchThreads("' OR 1=1 --"), []);
  assert.deepEqual(cd.searchThreads('').map(r => r.id), ['title', 'first', 'cwd', 'branch']);
  assert.deepEqual(cd.searchThreads('', { offset: 1, limit: 2 }).map(r => r.id), ['first', 'cwd']);
  assert.deepEqual(fs.readdirSync(home), before, '关闭的 WAL 库不应生成辅助文件');
});

test('查询能看见 WAL 新提交，任务标题在同一实例按 threadId 缓存', t => {
  const { home, session, cd } = fixture(t);
  session('active', event('task_started'));
  const db = database(home);
  try {
    insert(db, 'active', { title: '缓存标题' });
    assert.equal(cd.activeTasks().tasks[0].title, '缓存标题');
    db.exec("UPDATE threads SET title='新标题' WHERE id='active'");
    assert.equal(cd.searchThreads('')[0].title, '新标题');
    assert.equal(cd.activeTasks().tasks[0].title, '缓存标题');
    assert.equal(createCodexData({ codexHome: home }).activeTasks().tasks[0].title, '新标题');
  } finally {
    db.close();
  }
});

test('独立进程读实时 WAL 能看到最新提交，不改数据库、WAL 或共享内存内容', t => {
  const { home } = fixture(t);
  const db = database(home);
  try {
    insert(db, 'first');
    insert(db, 'latest', { updated: base + 1 });
    const snapshot = () => fs.readdirSync(home).filter(name => name.startsWith('state_'))
      .map(name => [name, fs.readFileSync(path.join(home, name))]);
    const before = snapshot();
    assert.equal(before.length, 3);
    // SQLite shares mappings for connections in a single process. The switcher
    // and the writer run in separate processes, so reproduce that boundary.
    execFileSync(process.execPath, ['--no-warnings', '-e', `
      const { createCodexData } = require('./codex-data.js');
      const cd = createCodexData({ codexHome: process.argv[1] });
      require('node:assert/strict').deepEqual(cd.searchThreads('').map(r => r.id), ['latest', 'first']);
    `, home], { cwd: path.dirname(__dirname), stdio: 'inherit' });
    assert.deepEqual(snapshot(), before);
  } finally {
    db.close();
  }
});

test('找不到数据库或文件损坏时返回空结果，保留任务且无需标题', t => {
  const { cd, home, session } = fixture(t);
  session('x', event('task_started'));
  const check = () => {
    assert.deepEqual(cd.searchThreads(''), []);
    assert.deepEqual(cd.usageByProject(), []);
    assert.equal(cd.relayText('x'), null);
    const state = cd.activeTasks();
    assert.equal(state.tasks[0].title, null);
    assert.equal(state.complete, true);
  };
  check();
  assert.deepEqual(fs.readdirSync(home), ['sessions']);
  fs.writeFileSync(path.join(home, 'state_12.sqlite'), 'invalid sqlite');
  check();
});

test('usageByProject 只计范围内的对话，合并同一户口和 other，归档可选', t => {
  const { cd, home } = fixture(t);
  const db = database(home);
  insert(db, 'a', { tokens: 20 });
  insert(db, 'b', { tokens: 30 });
  insert(db, 'c', { tokens: 9, user: null });
  insert(db, 'd', { tokens: 1, account: '' });
  insert(db, 'e', { tokens: 10, account: 'b' });
  insert(db, 'f', { tokens: 40, cwd: '/other' });
  insert(db, 'g', { tokens: 100, cwd: '/other', archived: 1 });
  insert(db, 'old', { tokens: 500, updated: base - 1 });
  db.close();
  const uk = userKey('u', 'a');
  const demo = { cwd: '/demo', total: 70, byUk: { [uk]: 50, [userKey('u', 'b')]: 10, other: 10 } };
  assert.deepEqual(cd.usageByProject({ sinceMs: base }),
    [demo, { cwd: '/other', total: 40, byUk: { [uk]: 40 } }]);
  assert.deepEqual(cd.usageByProject({ sinceMs: base, includeArchived: true }),
    [{ cwd: '/other', total: 140, byUk: { [uk]: 140 } }, demo]);
});

test('接力剥离所有白名单注入块，保留普通标签，丢弃空消息、开发者、系统和工具', t => {
  const { cd, home, session } = fixture(t);
  const injected = [
    'environment_context', 'user_instructions', 'INSTRUCTIONS', 'collaboration_mode',
    'user_shell_command', 'turn_aborted', 'apps_instructions', 'skills_instructions',
    'permissions instructions', 'system-reminder',
  ].map(tag => `<${tag}>\n隐藏内容\n</${tag}>`).join('\n');
  const file = session('relay',
    message('user', '超过最近两条') +
    message('user', '保留' + injected + '<div>代码</div>') +
    message('assistant', '答复', [{ type: 'output_text', text: '第二段' },
      { type: 'function_call_output', text: '不应输出' }]) +
    message('developer', '不应输出') + message('system', '不应输出') +
    line({ type: 'response_item', payload: { type: 'function_call_output', output: '不应输出' } }) +
    message('user', injected) +
    message('user', '<INSTRUCTIONS>外部<INSTRUCTIONS>隐藏内容</INSTRUCTIONS>尾部</INSTRUCTIONS>'));
  const db = database(home);
  insert(db, 'relay', { title: '示例', cwd: '/repo', branch: 'topic/relay', file });
  insert(db, 'empty', { file: session('empty', message('user', injected)) });
  db.close();
  const relay = cd.relayText('relay', { maxMessages: 2 });
  assert.match(relay, /# 示例/);
  assert.ok(relay.includes('/repo') && relay.includes('topic/relay'));
  assert.match(relay, /用户[\s\S]*保留<div>代码<\/div>[\s\S]*助手[\s\S]*答复\n第二段/);
  assert.doesNotMatch(relay, /超过最近|隐藏内容|不应输出|instructions/);
  assert.equal(cd.relayText('empty'), null);
  assert.equal(cd.relayText('absent'), null);
});

test('接力限制最近 8 条、每条 1500 字，可跨块截断且不切开 Unicode 字符', t => {
  const { cd, home, session } = fixture(t);
  const rows = Array.from({ length: 9 }, (_, i) => message('user', '第' + i + '条')).join('');
  const file = session('long', rows + message('assistant', '甲🐈乙' + '文'.repeat(MiB)));
  const db = database(home);
  insert(db, 'long', { file });
  db.close();
  const text = cd.relayText('long');
  assert.equal(text.match(/^### /gm).length, 8);
  assert.doesNotMatch(text, /第[01]条/);
  assert.ok(text.includes('第2条'));
  assert.equal([...text.split('\n').at(-1)].length, 1500);
  const short = cd.relayText('long', { maxMessages: 1, maxCharsPerMessage: 2 });
  assert.equal(short.split('\n').at(-1), '甲🐈');
  assert.doesNotMatch(short, /第8条/);
});

test('接力拒绝同前缀兄弟目录、相对路径越界和指向外部的符号链接', t => {
  const { cd, home, root } = fixture(t);
  const sibling = path.join(root, 'home-other');
  fs.mkdirSync(sibling);
  const outside = path.join(sibling, 'example.jsonl');
  fs.writeFileSync(outside, message('user', 'outside'));
  const link = path.join(home, 'link.jsonl');
  fs.symlinkSync(outside, link);
  const db = database(home);
  insert(db, 'absolute', { file: outside });
  insert(db, 'relative', { file: path.relative(home, outside) });
  insert(db, 'link', { file: link });
  db.close();
  for (const id of ['absolute', 'relative', 'link']) assert.equal(cd.relayText(id), null);
});

test('性能：约 60 MiB，冷启动与无变化时第二次调用 latestQuota + activeTasks', t => {
  const { cd, home, session } = fixture(t);
  const file = session('perf', '');
  const db = database(home);
  insert(db, 'perf', { title: '性能样本' });
  db.close();
  const row = message('assistant', 'x'.repeat(1900));
  const batch = row.repeat(500);
  for (let i = 0; i < 62; i++) fs.appendFileSync(file, batch);
  fs.appendFileSync(file, event('task_started') + quota(base + 1));
  const opts = { sinceMs: base };
  const poll = () => {
    const start = performance.now();
    const q = cd.latestQuota(opts);
    const status = cd.activeTasks(opts);
    const ms = performance.now() - start;
    assert.equal(q.at, base + 1);
    assert.equal(status.complete, true);
    assert.equal(status.tasks[0].title, '性能样本');
    return ms;
  };
  const cold = poll();
  const hot = poll();
  console.log(`${(fs.statSync(file).size / MiB).toFixed(2)} MiB, 31003 行 | 冷启动 ${cold.toFixed(3)} ms | 第二次 ${hot.toFixed(3)} ms (目标 < 5 ms)`);
  // Do not make scheduling noise on a shared machine a functional failure.
  if (hot >= 5) t.diagnostic('第二次调用超过 5 ms，请复测并检查缓存');
});

test('性能：30 个约 15 MiB 的会话，冷启动 latestQuota', t => {
  const { cd, session } = fixture(t);
  const messages = Buffer.from(message('assistant', 'x'.repeat(1900)).repeat(7800));
  let bytes = 0;
  for (let i = 0; i < 30; i++) {
    const at = base - i * 10000;
    const file = session('perf-' + i, '');
    fs.appendFileSync(file, messages);
    fs.appendFileSync(file, event('task_started', at) + quota(at));
    setMtime(file, at);
    bytes += fs.statSync(file).size;
  }
  const opts = { sinceMs: Date.now() - week };
  const start = performance.now();
  const latest = cd.latestQuota(opts);
  const ms = performance.now() - start;
  assert.equal(latest.threadId, 'perf-0');
  console.log(`30 个文件，共 ${(bytes / MiB).toFixed(2)} MiB | latestQuota 冷启动 ${ms.toFixed(3)} ms (目标 < 100 ms)`);
  if (ms >= 100) t.diagnostic('冷启动超过 100 ms，请复测并检查读取范围');
});

const { app, BrowserWindow, ipcMain, Tray, Menu, Notification, nativeImage, globalShortcut, clipboard, powerMonitor } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCodexData, userKey } = require('./codex-data');
const { createPlatform } = require('./platform');
const I18N = require('./i18n');
const { tr } = I18N;

if (process.platform === 'win32') app.setAppUserModelId('AccountHop'); // 通知要靠它对上开始菜单快捷方式

// 所有户口共用的 Codex 目录（对话记录、项目、设置都在这里），和官方启动方式一致
const SHARED_CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const SHARED_AUTH = path.join(SHARED_CODEX_HOME, 'auth.json');
const STOP_TIMEOUT_MS = Number(process.env.STOP_TIMEOUT_MS) || 10000;
const START_TIMEOUT_MS = Number(process.env.START_TIMEOUT_MS) || 20000;
const IDLE_DAYS = 14; // 超过这么多天没用就提醒切过去一次，免得登录过期
const DAY = 86400000;

// 旧版本（当时叫 ChatGPT Switcher）的数据：接着用原来的目录，不搬（Linux 上正在运行的 ChatGPT 可能还在用里面的目录）
const LEGACY_DATA = path.join(app.getPath('appData'), 'ChatGPT Switcher');
if (!fs.existsSync(path.join(app.getPath('userData'), 'accounts.json')) && fs.existsSync(path.join(LEGACY_DATA, 'accounts.json'))) app.setPath('userData', LEGACY_DATA);
const DATA_DIR = app.getPath('userData');
const STORE_FILE = path.join(DATA_DIR, 'accounts.json');
const JOURNAL = path.join(DATA_DIR, 'swap-journal.json'); // 换登录进行中的记录（只有身份和文件哈希，没有凭证）
const PROFILES_DIR = path.join(DATA_DIR, 'profiles');
const ICON = path.join(__dirname, 'icon.png');
// 打包后（Mac/Windows）直接运行程序本身；Linux/开发时是 electron <目录>
const SELF_ARGS = app.isPackaged ? [] : [__dirname];
const plat = createPlatform({ codexHome: SHARED_CODEX_HOME, appDir: __dirname, icon: ICON, selfArgs: SELF_ARGS });
// 'arg'：每个户口用自己的 --user-data-dir 启动（Linux）；'swap'：只有一个数据目录，切换时整个换掉（Mac/Windows）
const SWAP = plat.dataMode === 'swap';
const MARKER = '.accounthop-account'; // swap 模式下写在每个数据目录里：这个目录属于哪个户口

const PALETTE = ['#10a37f', '#3b82f6', '#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4', '#ef4444', '#84cc16'];
const DEFAULT_SETTINGS = { tray: true, notify: true, autostart: false, takeover: false, shortcut: 'Ctrl+Alt+C', lang: 'auto' };
const MODS = '(?:CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|AltGr|Shift|Super|Meta)';
const SHORTCUT_RE = new RegExp(`^(?:${MODS}\\+)+(?:[A-Z0-9]|F(?:[1-9]|1\\d|2[0-4])|Space|Tab|Return|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|Plus|[-=\\[\\];',./\\\\\`])$`, 'i');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cd = createCodexData({ codexHome: SHARED_CODEX_HOME });
const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
const tildify = (p) => (p && p.startsWith(os.homedir()) ? '~' + p.slice(os.homedir().length) : p);

// ---------- 户口存储 ----------
// accounts.json: { accounts: [{ id, name, color, login, quota, lastUsed }], lastId, authOwner, ownerSince, dataOwner, liveData, settings, notified }
// "default" 为现有的默认户口；login = 登录身份的哈希（用来认出登录文件属于谁）；authOwner = 共用目录里的登录属于哪个户口；
// ownerSince = 它从什么时候开始用这个登录（之后的额度记录都算它的）；quota = 切走时最后一次的额度记录；
// dataOwner（swap 模式）= 官方数据目录现在属于哪个户口；liveData = 第一次换目录时认定的官方数据目录
let storeWarning = null;
function loadStore() {
  const fresh = { accounts: [{ id: 'default', name: '默认户口' }], lastId: 'default', settings: { lang: 'auto' } };
  let text;
  try { text = fs.readFileSync(STORE_FILE, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return fresh;
    throw e;
  }
  try {
    const s = JSON.parse(text);
    if (Array.isArray(s.accounts) && s.accounts.some((a) => a.id === 'default')) {
      // 从只有中文的旧版本升级上来的：保持中文，不突然跟着系统变成英文
      if (!s.settings || !('lang' in s.settings)) s.settings = { ...s.settings, lang: 'zh' };
      return s;
    }
  } catch {}
  // 文件损坏：备份后再用默认值，绝不静默覆盖。不知道共用登录/数据目录属于谁：记成“没有主人”，
  // 换登录时会把它另存起来，而不是当成默认户口的
  const backup = `${STORE_FILE}.corrupt-${Date.now()}`;
  fs.renameSync(STORE_FILE, backup);
  storeWarning = tr('户口列表文件已损坏，已备份为 {backup}，各户口的数据目录仍在 {dir}。', { backup, dir: PROFILES_DIR });
  return { ...fresh, authOwner: null, dataOwner: null };
}
let store = loadStore();
// 界面语言：设置里选的，或者跟随系统（中文系统用中文，其他用英文）
const systemLocales = () => [process.env.ACCOUNTHOP_LANG, ...(safe(() => app.getPreferredSystemLanguages(), null) || []), safe(() => app.getLocale(), ''),
  process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG].filter(Boolean);
const applyLang = () => I18N.setLang(I18N.resolve(settings().lang, systemLocales()));

// 同步改名：Windows 上杀毒软件、索引服务会短暂占用刚写完/刚被关掉的程序用过的文件，重试一会儿
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function renameSyncRetry(src, dst) {
  for (let i = 0; ; i++) {
    try { fs.renameSync(src, dst); return; } catch (e) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || i >= 15) throw e;
      sleepSync(100);
    }
  }
}
function saveStore(next) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = STORE_FILE + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, JSON.stringify(next, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  renameSyncRetry(tmp, STORE_FILE); // 原子替换：写盘成功后才更新内存
  store = next;
}
function writeFileAtomic(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  const fd = fs.openSync(tmp, 'w', mode);
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  renameSyncRetry(tmp, file);
}

const settings = () => ({ ...DEFAULT_SETTINGS, ...(store.settings || {}) });
applyLang(); // 先按环境变量猜一次；app 准备好后再按系统语言定
// 默认户口用的是自带的名字时，跟着界面语言显示
const dispName = (a) => (a.id === 'default' && a.name === '默认户口' ? tr('默认户口') : a.name);
const nameOf = (id) => { const a = store.accounts.find((x) => x.id === id); return a ? dispName(a) : id; };
const hasAccount = (id) => store.accounts.some((a) => a.id === id);
const colorOf = (a) => a.color || PALETTE[Math.max(0, store.accounts.indexOf(a)) % PALETTE.length];
const profileData = (id) => path.join(PROFILES_DIR, id, 'user-data');
const stashOf = (id) => path.join(PROFILES_DIR, id, 'auth.json'); // 没在用的户口的登录放这里
const legacyAuthOf = (id) => path.join(PROFILES_DIR, id, 'codex-home', 'auth.json'); // 旧版本：每个户口独立 Codex 目录

// ---------- 数据目录 ----------
// 旧版本里官方数据目录/共用登录一直属于默认户口
const dataOwnerOf = (st) => (st.dataOwner === undefined ? 'default' : st.dataOwner);
const liveData = () => store.liveData || plat.defaultUserData();
const userDataOf = (id) => (SWAP ? (id === dataOwnerOf(store) ? liveData() : profileData(id)) : (id === 'default' ? liveData() : profileData(id)));

// ---------- 登录切换（共用记录，只换登录） ----------
// 正在用的户口的登录在 <共用 Codex 目录>/auth.json，其余户口的在 profiles/<id>/auth.json。
// 令牌刷新后旧令牌会失效，所以每个户口的登录永远只有一份：只移动，从不复制。
let authWarning = null;
const ownerIdOf = (st) => (st.authOwner === undefined ? 'default' : st.authOwner);

// 登录文件里的身份信息（只读、只留哈希和套餐类型）。按 inode+大小+修改时间缓存
const idCache = new Map();
function identityOf(file) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const key = `${st.ino}:${st.size}:${st.mtimeMs}`;
  const c = idCache.get(file);
  if (c && c.key === key) return c.v;
  let v = null;
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    const t = d.tokens;
    const claims = JSON.parse(Buffer.from(t.id_token.split('.')[1], 'base64url').toString());
    const au = claims['https://api.openai.com/auth'] || {};
    // 登录身份 = 账号 + 工作区（同一邮箱在个人/Team 工作区是两个不同的登录）
    const ws = t.account_id || au.chatgpt_account_id || '';
    if (claims.sub) {
      v = {
        login: crypto.createHash('sha256').update(`${claims.sub}\0${ws}`).digest('hex').slice(0, 16),
        uk: userKey(au.chatgpt_user_id || au.user_id, ws), // 对话记录里“是谁建的”用这个对上
        plan: au.chatgpt_plan_type || null,
        lastRefresh: Date.parse(d.last_refresh) || null,
      };
    }
  } catch {}
  idCache.set(file, { key, v });
  return v;
}
const loginOf = (file) => identityOf(file)?.login || null;
// 文件内容的哈希（不是凭证本身，不能还原）：崩溃恢复时认出“是不是同一份文件”
const hashOf = (file) => safe(() => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
const authFileOf = (id) => (id === ownerIdOf(store) ? SHARED_AUTH : fs.existsSync(stashOf(id)) ? stashOf(id) : legacyAuthOf(id));
// 某户口收着的登录是谁（实时读文件，不信 accounts.json 里可能过期的记录）
const stashedLogin = (id) => loginOf(stashOf(id)) || loginOf(legacyAuthOf(id)) || null;

function moveAuth(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
  if (fs.existsSync(dst)) renameSyncRetry(dst, `${dst}.stale-${Date.now()}`); // 正常不会发生；万一有，留着不删
  try { renameSyncRetry(src, dst); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    // 跨分区：先写同目录临时文件、落盘后原子改名，再删原件（中途崩溃的重复由 recoverJournal 清理）
    const tmp = `${dst}.tmp-${process.pid}`;
    try {
      fs.copyFileSync(src, tmp, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(tmp, 0o600);
      const fd = fs.openSync(tmp, 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } // Windows 只读句柄不能 fsync
      renameSyncRetry(tmp, dst);
    } catch (err) { try { fs.unlinkSync(tmp); } catch {} throw err; }
    fs.unlinkSync(src);
  }
  fs.chmodSync(dst, 0o600);
}

// 当前登录从什么时候开始用的；旧版本没记录时，用登录文件最后一次被搬动/改写的时间
function ownerSince() {
  if (store.ownerSince) return store.ownerSince;
  try { return fs.statSync(SHARED_AUTH).ctimeMs; } catch { return Date.now(); }
}
// 超过一周的额度记录没有意义（每周额度也重置了），而且一周以前的会话文件不缓存，每次都要重读
const liveQuota = () => (ownerIdOf(store) ? safe(() => cd.latestQuota({ sinceMs: Math.max(ownerSince(), Date.now() - 7 * DAY) })) : null);

// 上次换登录中途崩溃：按共用目录里登录文件的实际内容认定它属于谁
function recoverJournal() {
  let j;
  try { j = JSON.parse(fs.readFileSync(JOURNAL, 'utf8')); } catch { return; }
  const hasShared = fs.existsSync(SHARED_AUTH);
  const h = hasShared ? hashOf(SHARED_AUTH) : null;
  const login = hasShared ? loginOf(SHARED_AUTH) : null;
  let owner = ownerIdOf(store);
  if (h && h === j.toHash) owner = j.to;
  else if (h && h === j.fromHash) owner = j.from;
  else if (login && login === j.toLogin && j.toLogin !== j.fromLogin) owner = j.to;
  else if (login && login === j.fromLogin && j.toLogin !== j.fromLogin) owner = j.from;
  // 共用目录里没有登录：旧的已收好、新的还没搬进来（或者新户口本来就没登录）。谁的登录都不在共用目录里
  else if (!hasShared) owner = null;
  if (owner !== null && !hasAccount(owner)) owner = null;
  // 跨分区搬动中途崩溃会留下一模一样的两份：删掉收着的那份，保证只有一份
  if (owner && h && fs.existsSync(stashOf(owner)) && hashOf(stashOf(owner)) === h) fs.unlinkSync(stashOf(owner));
  saveStore({ ...store, authOwner: owner, ownerSince: Date.now() });
  fs.unlinkSync(JOURNAL);
}

// 换登录前要不要动共用目录的 auth.json（动的话，外部 codex 必须先关掉）
function willTouchAuth(id) {
  if (ownerIdOf(store) !== id) return true;
  if (!fs.existsSync(SHARED_AUTH)) return fs.existsSync(stashOf(id)) || fs.existsSync(legacyAuthOf(id));
  const login = loginOf(SHARED_AUTH);
  return !!login && store.accounts.some((a) => a.id !== id && stashedLogin(a.id) === login);
}

// 必须在 ChatGPT 和它的 Codex 后台进程全部退出后调用
function swapAuth(target) {
  recoverJournal();
  writeFileAtomic(JOURNAL, JSON.stringify({
    from: ownerIdOf(store), to: target, at: Date.now(),
    fromLogin: fs.existsSync(SHARED_AUTH) ? loginOf(SHARED_AUTH) : null,
    fromHash: fs.existsSync(SHARED_AUTH) ? hashOf(SHARED_AUTH) : null,
    toLogin: stashedLogin(target),
    toHash: hashOf(stashOf(target)) || hashOf(legacyAuthOf(target)),
  }), 0o600);
  const accounts = store.accounts.map(({ who, ...a }) => ({ ...a })); // who 是旧格式的身份，丢掉
  const find = (id) => accounts.find((a) => a.id === id);
  // 旧版本留下的独立登录：切换到该户口时才搬到新位置，其他户口的原封不动
  if (target !== 'default' && fs.existsSync(legacyAuthOf(target)) && !fs.existsSync(stashOf(target))) moveAuth(legacyAuthOf(target), stashOf(target));
  const recorded = find(ownerIdOf(store)) || null;
  // 每个户口的身份以它收着的登录文件为准（包括旧版本的位置）；没有登录文件就没有身份
  for (const a of accounts) {
    const s = stashedLogin(a.id);
    a.login = s || (a === recorded ? a.login : undefined);
  }
  const now = Date.now();
  const sinceNext = ownerIdOf(store) === target ? ownerSince() : now;
  let warning = null;
  if (fs.existsSync(SHARED_AUTH)) {
    const login = loginOf(SHARED_AUTH);
    // 这个登录属于别的户口就还给它；否则归给记录里的户口（在它的窗口里换了账号，也算它的）
    const owner = (login && accounts.find((a) => a !== recorded && a.login === login)) || recorded;
    if (!owner) {
      const keep = path.join(DATA_DIR, `auth-unknown-${now}.json`);
      moveAuth(SHARED_AUTH, keep);
      warning = tr('ChatGPT 里登录的账号不属于任何户口，它的登录已保存到 {path}。', { path: keep });
    } else {
      owner.login = login || undefined;
      // 这段时间的额度记录都是用这个登录产生的：记到它名下
      const q = liveQuota();
      if (q && (!owner.quota || q.at > owner.quota.at)) owner.quota = q;
      // 旧版本位置还留着同一个登录的旧副本：改名留着，保证在用的只有一份
      if (owner !== recorded && fs.existsSync(legacyAuthOf(owner.id))) fs.renameSync(legacyAuthOf(owner.id), `${legacyAuthOf(owner.id)}.stale-${now}`);
      if (owner.id === target) {
        // 已经是它的登录：不用搬；万一还收着一份旧的，改名留着
        if (fs.existsSync(stashOf(target))) fs.renameSync(stashOf(target), `${stashOf(target)}.stale-${now}`);
        saveStore({ ...store, accounts, authOwner: target, ownerSince: sinceNext });
        fs.unlinkSync(JOURNAL);
        authWarning = null;
        return;
      }
      owner.lastUsed = now;
      moveAuth(SHARED_AUTH, stashOf(owner.id));
    }
  } else if (recorded && recorded.login && !fs.existsSync(stashOf(recorded.id))) {
    warning = tr('「{name}」的登录不见了（可能在 ChatGPT 里退出了登录），下次切到它时需要重新登录。', { name: dispName(recorded) });
    recorded.login = undefined;
  }
  if (fs.existsSync(stashOf(target))) moveAuth(stashOf(target), SHARED_AUTH);
  else find(target).login = undefined; // 还没登录过（或登录已失去）：ChatGPT 会显示登录页，之后登录的账号就算它的
  saveStore({ ...store, accounts, authOwner: target, ownerSince: sinceNext });
  fs.unlinkSync(JOURNAL);
  authWarning = warning;
}

// ---------- 数据目录切换（swap 模式：Mac/Windows） ----------
// 官方数据目录永远是“当前户口”的；其他户口的在 profiles/<id>/user-data。每个目录里有标记文件写着属于谁，
// 所以中途崩溃也能认出来。Windows 上文件被占用时改名会失败：重试几秒，还不行就放弃（什么都没动）
let dataWarning = null;
const readMarker = (dir) => safe(() => fs.readFileSync(path.join(dir, MARKER), 'utf8').trim() || null);
const writeMarker = (dir, id) => fs.writeFileSync(path.join(dir, MARKER), id);
async function renameRetry(src, dst) {
  for (let i = 0; ; i++) {
    try { fs.renameSync(src, dst); return; } catch (e) {
      if (!['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(e.code) || i >= 25) {
        if (e.code === 'EXDEV') throw new Error(tr('ChatGPT 的数据目录和切换器的数据不在同一个磁盘上，没法切换。'));
        throw new Error(tr('ChatGPT 的数据目录正在被占用（{code}），请确认 ChatGPT 已完全退出后再试。', { code: e.code }));
      }
      await sleep(200);
    }
  }
}
// 按实际情况更正 dataOwner：目录里的标记最可信；官方目录不在 = 谁的数据都不在那里
function recoverData() {
  if (!SWAP) return;
  const live = liveData();
  let owner = dataOwnerOf(store);
  if (!fs.existsSync(live)) owner = null;
  else {
    const m = readMarker(live);
    if (m) owner = hasAccount(m) ? m : null;
    else {
      // 没标记：第一次用，或者官方目录不在时 ChatGPT 自己新建了它。归记录里的主人；没有记录就归当前登录的主人
      // （它是用那个登录打开的）。但那个户口如果另外存着一份数据，就认不出哪份是真的，不猜（切换时另存）
      const o = owner === null ? ownerIdOf(store) : owner;
      owner = o && hasAccount(o) && !fs.existsSync(profileData(o)) ? o : null;
      if (owner) safe(() => writeMarker(live, owner)); // 给现有目录记上主人
    }
  }
  if (owner !== null && !hasAccount(owner)) owner = null;
  if (owner !== store.dataOwner) saveStore({ ...store, dataOwner: owner });
}
async function swapData(target) {
  recoverData();
  // 认定后不再猜（Windows 有两个候选位置）。ChatGPT 还没在那里写过数据时先不认定，免得认错位置
  if (!store.liveData && fs.existsSync(path.join(liveData(), 'Local State'))) saveStore({ ...store, liveData: liveData() });
  const live = liveData();
  const owner = dataOwnerOf(store);
  dataWarning = null;
  let movedOut = null; // { dest, owner }：移入目标失败时用来复原
  if (owner === target && fs.existsSync(live)) { writeMarker(live, target); return; }
  if (fs.existsSync(live)) {
    const m = readMarker(live) || owner;
    const known = m && hasAccount(m);
    const dest = known ? profileData(m) : path.join(DATA_DIR, `user-data-unknown-${Date.now()}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest)) await renameRetry(dest, `${dest}.stale-${Date.now()}`); // 正常不会发生；留着不删
    if (known) writeMarker(live, m);
    await renameRetry(live, dest);
    movedOut = { dest, owner: known ? m : null };
    if (!known) dataWarning = tr('ChatGPT 的数据目录不属于任何户口，已另存到 {path}。', { path: dest });
  }
  saveStore({ ...store, dataOwner: null });
  const src = profileData(target);
  try {
    fs.mkdirSync(path.dirname(live), { recursive: true });
    if (fs.existsSync(src)) {
      writeMarker(src, target);
      await renameRetry(src, live);
    } else {
      // 还没用过：建一个空目录，ChatGPT 会当成第一次打开
      fs.mkdirSync(live, { recursive: true });
      writeMarker(live, target);
    }
  } catch (e) {
    // 原来的目录搬回去，保持切换前的样子（登录还没动）
    if (movedOut && !fs.existsSync(live)) {
      try { await renameRetry(movedOut.dest, live); saveStore({ ...store, dataOwner: movedOut.owner }); } catch {}
    }
    throw e;
  }
  saveStore({ ...store, dataOwner: target });
}

// ---------- 进程 ----------
const procs = () => plat.scan(); // 可能是一两秒前的结果（界面显示用）
const freshProcs = () => plat.fresh(); // 现查（做决定用）
const blockersOf = (sc) => sc.external.map(({ pid, label, canFocus }) => ({ pid, label, canFocus }));
const externalCodexError = (list) => tr('{who}正在使用当前登录。请先关掉它再切换，否则可能导致需要重新登录。', { who: list.map((b) => b.label).join(tr('、')) });

function readLock(userDataDir) {
  try {
    const m = /^(.*)-(\d+)$/.exec(fs.readlinkSync(path.join(userDataDir, 'SingletonLock')));
    return m ? { host: m[1], pid: Number(m[2]) } : null;
  } catch { return null; }
}

// 返回正在运行的户口 id 列表；认不出来的实例记为 'unknown'
function runningAccounts(sc = procs()) {
  const mains = sc.chatgpt.filter((p) => p.main).map((p) => p.pid);
  if (SWAP) {
    if (!mains.length) return [];
    const owner = dataOwnerOf(store);
    const ids = [owner && hasAccount(owner) ? owner : 'unknown'];
    if (mains.length > 1 && ids[0] !== 'unknown') ids.push('unknown'); // 有人手动用别的数据目录开了一个
    return ids;
  }
  // 用数据目录里的 SingletonLock（"主机名-pid"）认户口
  const left = new Set(mains);
  const ids = [];
  for (const a of store.accounts) {
    const lock = readLock(userDataOf(a.id));
    if (lock && lock.host === os.hostname() && left.has(lock.pid)) { ids.push(a.id); left.delete(lock.pid); }
  }
  if (left.size) ids.push('unknown');
  return ids;
}

// 某户口正在用的进程（删除户口时只关它）
const procsOf = (id) => async () => {
  const sc = await freshProcs();
  if (SWAP) return dataOwnerOf(store) === id ? sc.chatgpt : [];
  return sc.chatgpt.filter((p) => p.cmdline.includes(`--user-data-dir=${userDataOf(id)} `));
};
const allProcs = async () => (await freshProcs()).chatgpt;

// 关闭进程。普通模式：先正常关闭让 Chromium 保存 Cookie，超时返回 'timeout' 交给用户决定；
// force：用户已确认强制结束，反复强杀直到清空。全部退出后返回 'ok'，杀不掉返回 'stuck'
async function stopChatGPT(force = false, select = allProcs) {
  if (!force) {
    const signaled = new Set();
    const deadline = Date.now() + STOP_TIMEOUT_MS;
    for (;;) {
      const list = await select();
      if (!list.length) break;
      // 先只通知主进程（由它负责收尾子进程）；主进程已经不在时，残留的子进程也要通知
      const targets = list.some((p) => p.main) ? list.filter((p) => p.main) : list;
      for (const p of targets.filter((p) => !signaled.has(p.pid))) { signaled.add(p.pid); plat.kill(p.pid, false); }
      if (Date.now() > deadline) return 'timeout';
      await sleep(200);
    }
  }
  const deadline = Date.now() + 5000;
  for (;;) {
    const list = await select();
    if (!list.length) break;
    if (force) for (const p of [...list.filter((p) => p.main), ...list.filter((p) => !p.main)]) await plat.kill(p.pid, true);
    if (Date.now() > deadline) return 'stuck';
    await sleep(150);
  }
  await sleep(300);
  return 'ok';
}

// ChatGPT 的 Codex 后台进程。ChatGPT 退出后它们可能还在收尾、写登录文件，换登录前必须等它们退出
async function stopCodexChildren() {
  const left = async () => (await freshProcs()).codex.map((p) => p.pid);
  const deadline = Date.now() + 5000;
  while ((await left()).length && Date.now() < deadline) await sleep(200);
  for (const force of [false, true]) {
    const l = await left();
    if (!l.length) return true;
    for (const pid of l) await plat.kill(pid, force);
    const d = Date.now() + 2000;
    while ((await left()).length && Date.now() < d) await sleep(200);
  }
  return !(await left()).length;
}

// 只有确认该目录没有存活的 ChatGPT 主进程时，才清理强杀/崩溃留下的 Singleton* 文件
function clearStaleLock(userDataDir, sc) {
  const lock = readLock(userDataDir);
  if (!lock) return;
  const mains = new Set(sc.chatgpt.filter((p) => p.main).map((p) => p.pid));
  if (mains.has(lock.pid) || (SWAP && mains.size)) return; // 不比主机名：Mac 换网络/休眠后主机名会变
  for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    try { fs.unlinkSync(path.join(userDataDir, f)); } catch {}
  }
}

// extra：从官方图标/链接转来的参数（链接、文件），原样交给 ChatGPT
function launchChatGPT(id, extra = []) {
  const dir = userDataOf(id);
  const own = !SWAP && id !== 'default';
  if (own) fs.mkdirSync(dir, { recursive: true });
  clearStaleLock(dir, procs());
  return plat.launch({ userDataDir: own ? dir : null, extra });
}

async function waitRunning(id, launch) {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!runningAccounts(await freshProcs()).includes(id)) {
    if (launch.failed) return launch.failed;
    if (Date.now() > deadline) return tr('ChatGPT 启动失败：{s} 秒内没有检测到它在运行。', { s: START_TIMEOUT_MS / 1000 });
    await sleep(300);
  }
  return null;
}

// ---------- 状态快照（界面、托盘、命令行共用） ----------
// Codex 正在跑的任务。只看当前活着的 Codex 进程启动之后还有写入的会话，被强杀留下的“开始”事件不算
function tasksNow(sc) {
  const starts = [...sc.codex, ...sc.external].map((p) => p.startMs).filter(Boolean);
  if (!starts.length) return { task: null, unknown: false };
  // 一周没写过的会话不可能还在跑（也免得 VS Code 开了很久时每次都重读旧文件）
  const r = safe(() => cd.activeTasks({ sinceMs: Math.max(Math.min(...starts) - 5000, Date.now() - 7 * DAY) }));
  if (!r) return { task: null, unknown: true };
  const list = [...r.tasks].sort((a, b) => b.lastWrite - a.lastWrite);
  const t = list[0];
  return {
    unknown: !r.complete,
    task: t ? { threadId: t.threadId, title: t.title || null, project: t.cwd ? path.basename(t.cwd) : null, startedAt: t.startedAt,
      lastWrite: t.lastWrite, stalled: Date.now() - t.lastWrite > 5 * 60000, count: list.length } : null,
  };
}

// 多久没刷新登录了：以登录文件里的 last_refresh 为准（切过去看一眼不一定会刷新），没有才用切走的时间
function idleDaysOf(a, ownerId, idn) {
  if (a.id === ownerId || !idn) return a.id === ownerId ? 0 : null;
  const last = idn.lastRefresh || a.lastUsed || 0;
  return last ? Math.floor((Date.now() - last) / DAY) : null;
}

// Codex 设置成把登录存在系统钥匙串里时，没有 auth.json 可换
let credCache = { key: '', v: null };
function credWarning() {
  const f = path.join(SHARED_CODEX_HOME, 'config.toml');
  const st = safe(() => fs.statSync(f));
  const key = st ? `${st.mtimeMs}:${st.size}:${I18N.getLang()}` : I18N.getLang();
  if (credCache.key !== key) {
    const m = st && /^\s*cli_auth_credentials_store\s*=\s*["']?(\w+)/m.exec(safe(() => fs.readFileSync(f, 'utf8'), ''));
    credCache = { key, v: m && m[1] !== 'file' ? tr('Codex 设置成把登录存在系统钥匙串里（config.toml 的 cli_auth_credentials_store = "{v}"），切换器只能换 auth.json 文件里的登录。请改成 "file" 后重新登录一次。', { v: m[1] }) : null };
  }
  return credCache.v;
}

let lastQuotaSave = 0;
let persistQuota = true; // --list 只读，不写 accounts.json
function snapshot({ light = false } = {}) {
  const sc = procs();
  const runningIds = runningAccounts(sc);
  const ownerId = ownerIdOf(store);
  let mismatch = null;
  // 用官方图标/链接打开的 ChatGPT 用的是最后一次切换到的户口的登录，和窗口对不上（只有 arg 模式会这样）
  if (!SWAP && runningIds.length === 1 && runningIds[0] !== 'unknown' && ownerId && runningIds[0] !== ownerId
      && fs.existsSync(SHARED_AUTH) && !fs.existsSync(legacyAuthOf(runningIds[0]))) {
    mismatch = tr('现在打开的是「{a}」的窗口，但用的是「{b}」的登录（可能是从官方图标打开的）。点「{a}」可以换回它自己的登录。', { a: nameOf(runningIds[0]), b: nameOf(ownerId) });
  }
  // swap 模式：上次切换换完数据目录、换登录时失败了
  const dOwner = SWAP ? dataOwnerOf(store) : null;
  if (SWAP && dOwner && ownerId && dOwner !== ownerId && hasAccount(dOwner)) {
    mismatch = tr('ChatGPT 的窗口数据是「{a}」的，但登录是「{b}」的（上次切换没完成）。点「{a}」再切换一次可以修好。', { a: nameOf(dOwner), b: nameOf(ownerId) });
  }
  const live = liveQuota();
  // 当前户口的额度记录每分钟存一次，这样切换器关掉/崩溃也不会丢
  const owner = store.accounts.find((a) => a.id === ownerId);
  if (persistQuota && live && owner && (!owner.quota || live.at > owner.quota.at) && Date.now() - lastQuotaSave > 60000) {
    lastQuotaSave = Date.now();
    safe(() => saveStore({ ...store, accounts: store.accounts.map((a) => (a.id === ownerId ? { ...a, quota: live } : a)) }));
  }
  const accounts = store.accounts.map((a) => {
    const idn = identityOf(authFileOf(a.id));
    let quota = a.quota ? { ...a.quota, live: false } : null;
    if (a.id === ownerId && live) quota = { ...live, live: true };
    const idleDays = idleDaysOf(a, ownerId, idn);
    return { id: a.id, name: dispName(a), color: colorOf(a), plan: idn?.plan || null, loggedIn: !!idn, quota, idleDays, idleWarn: idleDays !== null && idleDays >= IDLE_DAYS };
  });
  const { task, unknown } = light ? { task: null, unknown: false } : tasksNow(sc);
  const trayOn = settings().tray;
  return {
    accounts,
    palette: PALETTE,
    idleDaysLimit: IDLE_DAYS,
    lastId: store.lastId,
    ownerId,
    runningIds,
    hasProcs: sc.chatgpt.length > 0,
    installed: plat.installed(),
    installHint: plat.installHint,
    warning: storeWarning || authWarning || dataWarning || credWarning() || mismatch,
    operation,
    task,
    taskUnknown: unknown,
    queue: queue ? { id: queue.id, since: queue.since, stage: queue.quietSince ? 'cooldown' : 'waiting', quietUntil: queue.quietSince ? queue.quietSince + 5000 : null } : null,
    blockers: light ? [] : blockersOf(sc),
    settings: settings(),
    shortcutError,
    // 托盘开着却显示不出来时才提示（关掉托盘不算“不可用”）
    trayActive: !trayOn || (!!tray && plat.trayAvailable() !== false),
    lang: I18N.getLang(),
    platform: { name: plat.name, trayLabel: plat.trayLabel, trayHint: plat.trayHint(), caps: plat.caps, mac: plat.name === 'darwin' },
  };
}

// ---------- 切换 ----------
// 所有入口（窗口、托盘、命令行、排队、官方图标）共用这一把锁，切换/删除一次只做一个
let busy = false, operation = null;
async function runExclusive(fn, op = null) {
  if (busy) return { ok: false, busy: true, error: tr('正在处理上一个操作，请稍候') };
  busy = true;
  operation = op;
  refreshTraySoon();
  try { return await fn(); } catch (e) { return { ok: false, error: e.message }; } finally { busy = false; operation = null; refreshTraySoon(); }
}
const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };
const progress = (data) => {
  if (operation) operation = { ...operation, phase: data.phase, from: data.from ?? operation.from, to: data.to ?? operation.to };
  send('progress', data);
};

// 切换到某户口。opts.restart：已在运行也重启（Ctrl+R）；opts.force：关闭超时后用户确认强制结束；opts.interrupt：任务在跑也切
async function doSwitch(id, opts = {}) {
  if (!hasAccount(id)) return { ok: false, error: tr('户口不存在') };
  await plat.ready();
  if (!plat.installed()) return { ok: false, error: plat.installHint };
  let sc = await freshProcs();
  const running = runningAccounts(sc);
  const touchAuth = willTouchAuth(id);
  recoverData();
  const touchData = SWAP && dataOwnerOf(store) !== id;
  const conflict = touchData && plat.dataConflict ? plat.dataConflict() : null;
  if (conflict) return { ok: false, error: conflict };
  const blocked = (s) => { const b = touchAuth ? blockersOf(s) : []; return b.length ? { ok: false, error: externalCodexError(b), blockers: b } : null; };
  const b1 = blocked(sc);
  if (b1) return b1;
  if (running.length === 1 && running[0] === id && !touchAuth && !touchData && !opts.restart && !opts.force) {
    launchChatGPT(id); // 已在运行：再启动一次只会把现有实例调到前台
    await sleep(800);
    if (runningAccounts(await freshProcs()).includes(id)) return { ok: true };
    // 恰好撞上它正在退出：继续走下面的冷启动
  }
  // 有 Codex 任务在跑：确认框之后才开始的任务也要拦住，除非用户明确选了“仍然切换”（Ctrl+R 重启、超时后强制结束本身就是明确操作）
  if (sc.chatgpt.length && !opts.interrupt && !opts.restart && !opts.force) {
    const t = tasksNow(sc).task;
    if (t) return { ok: false, task: t };
  }
  queue = null; // 用户直接切换了：不管切到哪，排队都作废
  if (sc.chatgpt.length) {
    progress({ phase: 'stopping', from: running.find((r) => r !== id) || running[0] || 'unknown', to: id });
    const r = await stopChatGPT(!!opts.force);
    if (r === 'timeout') {
      const alive = runningAccounts(await freshProcs());
      return { ok: false, timeout: true, from: alive.find((x) => x !== id) || alive[0] || 'unknown', to: id };
    }
    if (r === 'stuck') return { ok: false, error: tr('有 ChatGPT 进程无法结束，请手动关闭后再试。') };
  }
  if (!(await stopCodexChildren())) return { ok: false, error: tr('ChatGPT 的 Codex 后台进程无法结束，没有切换登录，请稍后再试。') };
  sc = await freshProcs();
  if (sc.chatgpt.length) return { ok: false, error: tr('切换过程中又有 ChatGPT 被打开了，已停止切换，请再试一次。') };
  const b2 = blocked(sc);
  if (b2) return b2;
  // 先换数据目录（Windows 上可能因为文件被占用失败，失败时登录还没动），再换登录
  if (touchData) await swapData(id);
  swapAuth(id);
  progress({ phase: 'starting', to: id });
  saveStore({ ...store, lastId: id });
  const err = await waitRunning(id, launchChatGPT(id));
  return err ? { ok: false, error: err } : { ok: true };
}

// 托盘/命令行/排队发起的切换：界面同步显示进度；窗口没开着时用通知告诉结果
let pendingExternal = null;
async function switchFromMain(id, opts = {}, { announce = false, source = 'tray' } = {}) {
  // 拿到锁之后才告诉界面“开始了”，免得打断窗口里正在进行的操作
  const result = await runExclusive(() => { send('external', { stage: 'start', to: id }); return doSwitch(id, opts); }, { phase: 'waiting', from: null, to: id, source });
  const hidden = !win || !win.isVisible();
  if (result.busy) { if (hidden) notify(tr('没有切换'), result.error); return result; }
  // 排队的切换撞上刚开始的新任务：继续排队等，不打扰用户
  const requeued = source === 'queue' && !!result.task;
  const end = { stage: 'end', to: id, result: requeued ? { ok: false, requeued: true } : result };
  if (requeued) { send('external', end); return result; }
  if (result.timeout || result.blockers || result.task) {
    // 需要用户决定/处理：窗口还没加载好时，等它加载完再把结果交给它
    if (!win || win.webContents.isLoading()) pendingExternal = end; else send('external', end);
    showWindow();
    return result;
  }
  send('external', end);
  if (!result.ok && hidden) notify(tr('没有切换'), result.error);
  else if (result.ok && announce) notify(tr('已切换'), tr('现在用的是「{name}」。', { name: nameOf(id) }));
  return result;
}

// 跑完再切：Codex 任务结束、安静 5 秒后自动切
let queue = null; // { id, since, quietSince, stallNotified }
let lastTick = Date.now();
async function queueTick() {
  const now = Date.now();
  const gap = now - lastTick;
  lastTick = now;
  if (!queue || busy) return;
  if (gap > 10000) queue.quietSince = null; // 休眠/卡住过：重新计时，等 Codex 恢复
  if (!hasAccount(queue.id)) { queue = null; return; }
  const { task: t, unknown } = tasksNow(await freshProcs());
  if (!queue) return;
  if (t || unknown) { // 读不准有没有任务时也等，绝不冒险打断
    queue.quietSince = null;
    if (t && !queue.stallNotified && now - t.lastWrite > 5 * 60000) {
      queue.stallNotified = true;
      notify(tr('排队的切换还在等'), tr('Codex 任务「{title}」5 分钟没有动静了，可能在等你确认。', { title: t.title || tr('未命名任务') }));
    }
    return;
  }
  if (!queue.quietSince) { queue.quietSince = now; return; }
  if (now - queue.quietSince < 5000) return;
  const q = queue;
  queue = null;
  const r = await switchFromMain(q.id, {}, { announce: true, source: 'queue' });
  if (r.task) queue = { ...q, quietSince: null }; // 这期间又开始了新任务：继续等
}

// ---------- 通知 ----------
function notify(title, body) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: ICON });
  n.on('click', showWindow);
  n.show();
}

// 每分钟检查：额度恢复、久没用。抗休眠（不依赖长定时器），提醒过的记在 accounts.json 里不重复
function checkReminders() {
  if (!settings().notify) return;
  const now = Date.now();
  const s = snapshot({ light: true });
  const notified = { ...(store.notified || {}) };
  let changed = false;
  const once = (key, title, body) => { if (notified[key]) return; notified[key] = now; changed = true; notify(title, body); };
  for (const a of s.accounts) {
    const q = a.quota;
    for (const k of ['primary', 'secondary']) {
      const w = q && q[k];
      if (w && w.resetsAt && now >= w.resetsAt && now - w.resetsAt < 3 * DAY && w.used >= 90) {
        // resets_at 在不同记录里会差几秒：按 5 分钟取整去重
        once(`reset:${a.id}:${w.windowMin}:${Math.round(w.resetsAt / 300000)}`, tr('额度应该已经恢复'), tr('「{name}」的{win}额度已到重置时间，可以切过去用了。', { name: a.name, win: winLabel(w) }));
      }
    }
    if (a.idleWarn) {
      const raw = store.accounts.find((x) => x.id === a.id);
      const idn = identityOf(authFileOf(a.id));
      once(`idle:${a.id}:${idn?.lastRefresh || raw.lastUsed || 0}`, tr('有户口很久没用了'), tr('「{name}」已经 {n} 天没刷新登录，建议切过去用一次，免得登录过期。', { name: a.name, n: a.idleDays }));
    }
  }
  for (const [k, t] of Object.entries(notified)) if (now - t > 30 * DAY) { delete notified[k]; changed = true; }
  if (changed) safe(() => saveStore({ ...store, notified }));
}

// ---------- 托盘 ----------
let tray = null, traySig = '', trayTimer = null;
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
let baseIcon = null;
// 图标右下角画一个当前户口颜色的圆点
function trayIcon(color) {
  const { px, scale } = plat.trayIcon;
  if (!baseIcon) baseIcon = nativeImage.createFromPath(ICON).resize({ width: px, height: px });
  if (!color) return scale === 1 ? baseIcon : nativeImage.createFromBitmap(baseIcon.toBitmap(), { width: px, height: px, scaleFactor: scale });
  const buf = Buffer.from(baseIcon.toBitmap()); // BGRA
  const [r, g, b] = hexRgb(color);
  const c = px - px / 4, rad = px * 0.1875, ring = px * 0.234;
  for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) {
    const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
    const o = (y * px + x) * 4;
    if (d <= rad) { buf[o] = b; buf[o + 1] = g; buf[o + 2] = r; buf[o + 3] = 255; }
    else if (d <= ring) { buf[o] = 23; buf[o + 1] = 23; buf[o + 2] = 23; buf[o + 3] = 255; }
  }
  return nativeImage.createFromBitmap(buf, { width: px, height: px, scaleFactor: scale });
}
const isReset = (w, now = Date.now()) => !!(w && w.resetsAt && now >= w.resetsAt);
const pct = (w, now = Date.now()) => (!w ? null : isReset(w, now) ? 0 : Math.round(w.used));
// 按窗口长度命名，不假设 primary 一定是 5 小时
const winLabel = (w) => (w.windowMin === 300 ? tr('5 小时') : w.windowMin === 10080 ? tr('每周') : w.windowMin >= 1440 ? tr('{n} 天', { n: Math.round(w.windowMin / 1440) }) : tr('{n} 小时', { n: Math.round(w.windowMin / 60) }));
function quotaLabel(q) {
  if (!q) return '';
  return [q.primary, q.secondary].filter(Boolean).map((w) => `${winLabel(w)} ${pct(w)}%`).join(' · ');
}

function refreshTray() {
  if (!tray) return;
  const s = snapshot({ light: true });
  const cur = s.accounts.find((a) => a.id === s.runningIds.find((r) => r !== 'unknown'));
  const lines = s.accounts.map((a) => [a.id, a.name, quotaLabel(a.quota), s.runningIds.includes(a.id)]);
  const sig = JSON.stringify([cur?.color, lines, !!s.queue, busy]);
  if (sig === traySig) return;
  traySig = sig;
  tray.setImage(trayIcon(cur?.color));
  tray.setToolTip(cur ? tr('当前户口：{name}', { name: cur.name }) : tr('户口切换 AccountHop'));
  const items = s.accounts.map((a) => ({
    label: `${a.name}${quotaLabel(a.quota) ? `   ${quotaLabel(a.quota)}` : ''}`,
    type: 'checkbox',
    checked: s.runningIds.includes(a.id),
    enabled: !busy,
    click: () => { showWindow(); askSwitch(a.id); }, // 用窗口里同一个确认框（GNOME 常把原生对话框压在后面）
  }));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: busy ? tr('正在切换…') : cur ? tr('当前：{name}', { name: cur.name }) : tr('ChatGPT 没在运行'), enabled: false },
    ...(s.queue ? [{ label: tr('排队中：任务跑完后切到「{name}」', { name: nameOf(s.queue.id) }), enabled: false }, { label: tr('取消排队'), click: () => { queue = null; refreshTraySoon(); } }] : []),
    { type: 'separator' },
    ...items,
    { type: 'separator' },
    { label: tr('打开切换器'), click: showWindow },
    { label: tr('退出切换器'), click: quitApp },
  ]));
}
let trayKick = null;
const refreshTraySoon = () => { clearTimeout(trayKick); trayKick = setTimeout(() => safe(refreshTray), 300); };

function applyTray() {
  if (settings().tray) {
    if (!tray) {
      tray = new Tray(trayIcon(null));
      tray.setToolTip(tr('户口切换 AccountHop'));
      if (plat.name !== 'darwin') tray.on('click', showWindow); // Mac 上点图标就是打开菜单
      trayTimer = setInterval(() => safe(refreshTray), 5000);
    }
    traySig = '';
    safe(refreshTray);
  } else if (tray) {
    clearInterval(trayTimer);
    tray.destroy();
    tray = null;
  }
}

// ---------- 快捷键 ----------
let shortcutError = null;
function applyShortcut() {
  globalShortcut.unregisterAll();
  shortcutError = null;
  const acc = settings().shortcut;
  if (!acc) return;
  try {
    if (!globalShortcut.register(acc, toggleWindow)) shortcutError = tr('{key} 已被别的程序占用，换一个试试。', { key: acc });
  } catch { shortcutError = tr('快捷键格式不对：{key}', { key: acc }); }
}
// 保存前先试一下：格式不对或被占用就不保存
function tryShortcut(acc) {
  if (!SHORTCUT_RE.test(acc)) return tr('快捷键格式不对：{key}（至少要有一个修饰键加一个普通键）', { key: acc });
  globalShortcut.unregisterAll();
  let err = null;
  try { if (!globalShortcut.register(acc, () => {})) err = tr('{key} 已被别的程序占用，换一个试试。', { key: acc }); } catch { err = tr('快捷键格式不对：{key}', { key: acc }); }
  globalShortcut.unregisterAll();
  return err;
}

// 从官方图标/链接打开（Linux 接管官方图标时）：用正在运行的户口（转发链接），没在运行就用当前登录所属的户口
async function openChatGPT(extra) {
  await plat.ready();
  if (!plat.installed()) { notify(tr('没有找到 ChatGPT'), plat.installHint); return; }
  for (let i = 0; busy && i < 300; i++) await sleep(200); // 正在切换：等它做完再打开，免得开到错的户口
  if (busy) { notify(tr('没有打开 ChatGPT'), tr('切换器一直在忙，请稍后再点一次。')); return; }
  const r = await runExclusive(async () => {
    const ids = runningAccounts(await freshProcs());
    const known = ids.filter((x) => x !== 'unknown');
    if (known.length) { launchChatGPT(known[0], extra); return { ok: true }; } // 已在运行：Chromium 会把链接交给它
    const owner = SWAP ? dataOwnerOf(store) : ownerIdOf(store);
    // 有不认识的实例在跑，或当前登录不属于任何户口：不猜，交给用户选
    if (ids.length || !hasAccount(owner)) return { ok: false, ask: true };
    progress({ phase: 'starting', to: owner });
    // 等它真的跑起来再放锁，免得这期间别的切换把登录搬走
    const err = await waitRunning(owner, launchChatGPT(owner, extra));
    return err ? { ok: false, error: err } : { ok: true };
  }, { phase: 'starting', from: null, to: null, source: 'icon' });
  if (r.ask) {
    showWindow();
    notify(tr('请选一个户口'), tr('当前登录不属于任何户口（或有不认识的 ChatGPT 在运行），请在切换器里选一个户口打开。'));
  } else if (!r.ok) notify(tr('没有打开 ChatGPT'), r.error);
}

// ---------- IPC ----------
ipcMain.handle('state', () => snapshot());

ipcMain.handle('add', (_e, name) => {
  name = String(name || '').trim().slice(0, 40);
  if (!name) return { ok: false, error: tr('名称不能为空') };
  if (store.accounts.some((a) => a.name === name)) return { ok: false, error: tr('已有同名户口') };
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const used = new Set(store.accounts.map(colorOf));
  const color = PALETTE.find((c) => !used.has(c)) || PALETTE[store.accounts.length % PALETTE.length];
  try { saveStore({ ...store, accounts: [...store.accounts, { id, name, color }] }); } catch (e) {
    return { ok: false, error: tr('保存失败：{msg}', { msg: e.message }) };
  }
  refreshTraySoon();
  return { ok: true, id };
});

ipcMain.handle('rename', (_e, id, name, color) => {
  name = String(name || '').trim().slice(0, 40);
  if (!name) return { ok: false, error: tr('名称不能为空') };
  if (!hasAccount(id)) return { ok: false, error: tr('户口不存在') };
  if (store.accounts.some((a) => a.id !== id && a.name === name)) return { ok: false, error: tr('已有同名户口') };
  if (color !== undefined && !PALETTE.includes(color)) return { ok: false, error: tr('颜色不对') };
  try { saveStore({ ...store, accounts: store.accounts.map((a) => (a.id === id ? { ...a, name, ...(color ? { color } : {}) } : a)) }); } catch (e) {
    return { ok: false, error: tr('保存失败：{msg}', { msg: e.message }) };
  }
  refreshTraySoon();
  return { ok: true };
});

ipcMain.handle('switch', (_e, id, opts = {}) => runExclusive(() => doSwitch(id, opts || {}), { phase: 'waiting', from: null, to: id, source: 'window' }));

ipcMain.handle('queueSwitch', (_e, id) => {
  if (!hasAccount(id)) return { ok: false, error: tr('户口不存在') };
  queue = { id, since: Date.now() };
  refreshTraySoon();
  return { ok: true };
});
ipcMain.handle('cancelQueue', () => { queue = null; refreshTraySoon(); return { ok: true }; });

ipcMain.handle('remove', (_e, id) => runExclusive(async () => {
  if (id === 'default') return { ok: false, error: tr('默认户口不能删除') };
  if (typeof id !== 'string' || !/^[a-z0-9]+$/.test(id) || !hasAccount(id)) return { ok: false, error: tr('户口不存在') };
  await plat.ready(); // Windows：先查到 ChatGPT 装在哪，才知道数据目录在哪
  recoverData();
  const select = procsOf(id);
  if ((await select()).length) {
    progress({ phase: 'stopping', from: id });
    let r = await stopChatGPT(false, select); // 只关这个户口，不影响其他实例
    if (r === 'timeout') r = await stopChatGPT(true, select); // 数据反正要删，超时直接强制结束
    if (r !== 'ok') return { ok: false, error: tr('该户口的 ChatGPT 进程无法结束，未删除任何数据。') };
  }
  const ownsAuth = ownerIdOf(store) === id;
  const ownsData = SWAP && dataOwnerOf(store) === id;
  let dropShared = false;
  if (ownsAuth || ownsData) {
    // 它的登录/数据正在共用位置：确认没有 ChatGPT/Codex 在用（等待期间可能又有人打开了，所以等完再查一次）
    const inUse = { ok: false, error: tr('还有 ChatGPT 或 Codex 进程在使用它的登录，请先切换到其他户口再删除。') };
    if ((await allProcs()).length || !(await stopCodexChildren())) return inUse;
    const sc = await freshProcs();
    if (sc.chatgpt.length) return inUse;
    if (ownsAuth && fs.existsSync(SHARED_AUTH)) {
      const ext = blockersOf(sc);
      if (ext.length) return { ok: false, error: externalCodexError(ext) };
      // 这个登录属于别的户口就还给它（按各户口实际收着的文件认），否则随它一起删除
      const login = loginOf(SHARED_AUTH);
      const other = login && store.accounts.find((a) => a.id !== id && stashedLogin(a.id) === login);
      if (other) moveAuth(SHARED_AUTH, stashOf(other.id)); else dropShared = true;
    }
  }
  if (queue && queue.id === id) queue = null;
  // 先保存列表再删文件：中途崩溃最多留下孤立文件，不会删掉还在列表里的户口
  saveStore({
    ...store,
    accounts: store.accounts.filter((a) => a.id !== id),
    lastId: store.lastId === id ? 'default' : store.lastId,
    ...(ownsAuth ? { authOwner: null } : {}),
    ...(ownsData ? { dataOwner: null } : {}),
  });
  if (dropShared) safe(() => fs.unlinkSync(SHARED_AUTH));
  const stamp = Date.now();
  const trash = [];
  const dir = path.join(PROFILES_DIR, id);
  fs.mkdirSync(PROFILES_DIR, { recursive: true });
  if (fs.existsSync(dir)) { const t = path.join(PROFILES_DIR, `.trash-${id}-${stamp}`); await renameRetry(dir, t); trash.push(t); }
  if (ownsData && fs.existsSync(liveData())) {
    const t = path.join(PROFILES_DIR, `.trash-${id}-data-${stamp}`);
    try { await renameRetry(liveData(), t); trash.push(t); } catch { /* 删不掉就留着，下次切换时会另存，不会算到别的户口头上 */ }
  }
  for (const t of trash) fs.promises.rm(t, { recursive: true, force: true }).catch(() => {});
  return { ok: true };
}, { phase: 'removing', from: id, to: null, source: 'window' }));

// 对话记录里的“谁建的”对上户口
function ukMap() {
  const m = new Map();
  for (const a of store.accounts) { const uk = identityOf(authFileOf(a.id))?.uk; if (uk) m.set(uk, a.id); }
  return m;
}
ipcMain.handle('search', (_e, q) => {
  const m = ukMap();
  return safe(() => cd.searchThreads(String(q || '').slice(0, 200), { limit: 50 }), []).map((t) => ({
    id: t.id, title: t.title || tr('未命名对话'), project: t.cwd ? path.basename(t.cwd) : null, branch: t.branch || null,
    updatedAt: t.updatedAt, accountId: (t.uk && m.get(t.uk)) || null,
  }));
});
ipcMain.handle('relayText', (_e, threadId) => {
  if (typeof threadId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(threadId)) return { ok: false, error: tr('无效的对话 ID') };
  const text = safe(() => cd.relayText(threadId));
  return text ? { ok: true, text } : { ok: false, error: tr('没读到这个对话的内容') };
});
ipcMain.handle('copyText', async (_e, text) => { await clipboard.writeText(String(text || '').slice(0, 500000)); return { ok: true }; }); // Electron 45 起剪贴板接口是异步的
ipcMain.handle('stats', () => {
  const m = ukMap();
  const projects = safe(() => cd.usageByProject({ sinceMs: Date.now() - 7 * DAY }), []).slice(0, 12).map((p) => {
    const byAccount = {};
    for (const [uk, n] of Object.entries(p.byUk || {})) { const k = m.get(uk) || 'other'; byAccount[k] = (byAccount[k] || 0) + n; }
    return { name: p.cwd ? path.basename(p.cwd) : tr('（无项目）'), cwd: tildify(p.cwd), total: p.total, byAccount };
  });
  return { projects };
});

ipcMain.handle('setSetting', (_e, key, value) => {
  if (typeof key !== 'string' || !Object.hasOwn(DEFAULT_SETTINGS, key)) return { ok: false, error: tr('没有这个设置') };
  if (key === 'takeover' && value && !plat.caps.takeover) return { ok: false, error: tr('这个系统不需要接管官方图标。'), settings: settings() };
  if (key === 'shortcut') {
    value = String(value || '').slice(0, 60);
    if (value) {
      const err = tryShortcut(value);
      applyShortcut(); // 恢复原来的
      if (err) return { ok: false, error: err, settings: settings(), shortcutError };
    }
  } else if (key === 'lang') {
    if (!['auto', 'zh', 'en'].includes(value)) return { ok: false, error: tr('没有这个设置'), settings: settings() };
  } else value = !!value;
  try {
    if (key === 'autostart') plat.setAutostart(value);
    if (key === 'takeover') plat.setTakeover(value);
  } catch (e) { return { ok: false, error: e.message, settings: settings() }; }
  saveStore({ ...store, settings: { ...settings(), [key]: value } });
  if (key === 'tray') applyTray();
  if (key === 'shortcut') applyShortcut();
  if (key === 'lang') { applyLang(); refreshTraySoon(); }
  return { ok: true, settings: settings(), shortcutError, lang: I18N.getLang() };
});
// 录快捷键时先停掉全局快捷键，免得按下现在的组合键把窗口藏起来
ipcMain.handle('shortcutRecording', (_e, on) => { if (on) globalShortcut.unregisterAll(); else applyShortcut(); return { ok: true }; });

ipcMain.handle('focusBlocker', async (_e, pid) => {
  const b = (await freshProcs()).external.find((x) => x.pid === Number(pid));
  if (!b) return { ok: false, error: tr('它已经关掉了') };
  return (await plat.focusProcess(b.pid, b.cwd && path.basename(b.cwd))) ? { ok: true } : { ok: false, error: tr('没找到它的窗口') };
});

// 诊断信息：只有路径、进程号和状态，没有任何登录内容
function doctorText() {
  const sc = procs();
  const live = liveData();
  const lines = [
    `${tr('户口切换 AccountHop')} ${app.getVersion()} · ${plat.name} ${os.release()} ${process.arch} · Electron ${process.versions.electron}`,
    tr('切换方式：{m}', { m: SWAP ? tr('整个数据目录换掉') : tr('每个户口自己的 --user-data-dir') }),
    ...plat.doctor(),
    tr('官方数据目录：{path}（{st}）{fixed}', { path: tildify(live), st: fs.existsSync(live) ? tr('存在，标记 {m}', { m: readMarker(live) || tr('无') }) : tr('不存在'), fixed: store.liveData ? tr('（已认定）') : '' }),
    tr('Codex 目录：{path}；auth.json {st}{kc}', { path: tildify(SHARED_CODEX_HOME), st: fs.existsSync(SHARED_AUTH) ? tr('存在') : tr('不存在'), kc: credWarning() ? tr('；登录存在系统钥匙串') : '' }),
    tr('登录属于：{a}；数据目录属于：{d}', { a: store.authOwner === undefined ? tr('default（默认）') : store.authOwner ?? tr('无'), d: SWAP ? (store.dataOwner === undefined ? tr('default（默认）') : store.dataOwner ?? tr('无')) : '—' }),
    tr('户口：{list}', { list: store.accounts.map((a) => `${a.id}${fs.existsSync(stashOf(a.id)) ? tr('·有登录') : ''}${fs.existsSync(profileData(a.id)) ? tr('·有数据') : ''}`).join(tr('，')) }),
    tr('进程：ChatGPT {n} 个（主进程 {main}），它的 Codex {c} 个，外部 codex {ext}', { n: sc.chatgpt.length, main: sc.chatgpt.filter((p) => p.main).map((p) => p.pid).join(',') || tr('无'), c: sc.codex.length, ext: sc.external.map((e) => e.label).join(tr('、')) || tr('无') }),
    tr('运行中的户口：{list}', { list: runningAccounts(sc).join(',') || tr('无') }),
  ];
  return lines.join('\n');
}
ipcMain.handle('doctor', () => doctorText());

function cleanTrash() {
  try {
    for (const f of fs.readdirSync(PROFILES_DIR)) {
      if (f.startsWith('.trash-')) fs.promises.rm(path.join(PROFILES_DIR, f), { recursive: true, force: true }).catch(() => {});
    }
  } catch {}
}

// ---------- 窗口 ----------
let win = null, quitting = false, pendingAsk = null;
function createWindow(show = true) {
  win = new BrowserWindow({
    width: 380,
    height: 600,
    minWidth: 340,
    maxWidth: 560,
    minHeight: 420,
    show,
    title: tr('户口切换 AccountHop'),
    backgroundColor: '#111113',
    autoHideMenuBar: true,
    icon: ICON,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  if (plat.name !== 'darwin') win.setMenu(null);
  // 托盘开着时，关窗口 = 收到托盘，不退出
  win.on('close', (e) => { if (!quitting && tray && settings().tray) { e.preventDefault(); win.hide(); } });
  win.on('closed', () => { win = null; });
  win.webContents.on('did-finish-load', () => {
    if (pendingExternal) { send('external', pendingExternal); pendingExternal = null; }
    if (pendingAsk) { send('ask-switch', pendingAsk); pendingAsk = null; }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
}
function showWindow() {
  if (!win) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  plat.activateWindow(win);
}
function toggleWindow() {
  if (win && win.isVisible() && win.isFocused()) {
    if (tray && settings().tray) { win.hide(); if (plat.name === 'darwin') app.hide(); } else win.minimize();
  }
  else showWindow();
}
function askSwitch(id) {
  if (win && !win.webContents.isLoading()) send('ask-switch', id);
  else pendingAsk = id;
}
async function quitApp() {
  quitting = true;
  while (busy) await sleep(200); // 切换/删除进行中：等它做完再退出，避免关了旧的却没起新的
  app.quit();
}

// ---------- 命令行：accounthop [序号|名字] [--yes] | --list ----------
function parseCli(argv) {
  const i = argv.indexOf('--cli');
  if (i < 0) return null;
  const rest = argv.slice(i + 1);
  return {
    list: rest.includes('--list') || rest.includes('-l'),
    help: rest.includes('--help') || rest.includes('-h'),
    doctor: rest.includes('--doctor'),
    yes: rest.includes('--yes') || rest.includes('-y'),
    target: (rest.find((a) => a.startsWith('--target=')) || '').slice(9) || null, // 脚本把位置参数编码成 --target=，Chromium 会打乱位置参数
  };
}
function resolveAccount(t) {
  if (/^[1-9]$/.test(t)) return store.accounts[Number(t) - 1] || null;
  const exact = store.accounts.find((a) => a.name === t);
  if (exact) return exact;
  const pre = store.accounts.filter((a) => a.name.toLowerCase().startsWith(t.toLowerCase()));
  return pre.length === 1 ? pre[0] : null;
}
const fmtReset = (ms) => {
  if (!ms) return '';
  const d = new Date(ms), now = new Date();
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return tr('{t} 重置', { t: d.toDateString() === now.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}` });
};
function printList() {
  const s = snapshot();
  const out = s.accounts.map((a, i) => {
    const q = a.quota;
    const part = (w) => (w ? `${winLabel(w)} ${pct(w)}%${isReset(w) ? tr('（应该已重置）') : w.resetsAt ? tr('（{x}）', { x: fmtReset(w.resetsAt) }) : ''}` : null);
    const qs = q ? [part(q.primary), part(q.secondary)].filter(Boolean).join(' · ') : tr('还没有额度记录');
    const tags = [a.plan && a.plan[0].toUpperCase() + a.plan.slice(1), s.runningIds.includes(a.id) && tr('运行中'), !a.loggedIn && tr('未登录')].filter(Boolean).join(' · ');
    return `${s.runningIds.includes(a.id) ? '*' : ' '} ${i + 1}. ${a.name}${tags ? `  [${tags}]` : ''}\n     ${qs}${q && !q.live ? tr('（记录于 {t}）', { t: new Date(q.at).toLocaleString(I18N.locale(), { hour12: false }) }) : ''}`;
  });
  process.stdout.write(out.join('\n') + '\n');
}
const help = () => tr(`用法：
  accounthop            打开切换器
  accounthop 2          弹出切换到第 2 个户口的确认（也可以写户口名字或开头几个字）
  accounthop 2 --yes    直接切换（Codex 正在跑任务时不会切）
  accounthop --list     列出户口、运行状态和额度
  accounthop --doctor   诊断信息（没有任何登录内容）
`);

const trayMode = () => !!tray && settings().tray;
// 处理启动参数（首次启动或第二个实例转来的）
function handleArgs(argv, startup = false) {
  // 只是来转一下（没托盘时）：做完就退出，不常驻
  const leaveSoon = () => { if (startup && !trayMode()) setTimeout(() => { if (!win) quitApp(); }, 800); };
  if (argv.includes('--open-chatgpt')) {
    openChatGPT(argv.filter((a) => a.startsWith('--open-arg=')).map((a) => a.slice(11))).catch(() => {}).finally(leaveSoon);
    return;
  }
  const cli = parseCli(argv);
  if (cli && cli.target) {
    const a = resolveAccount(cli.target);
    if (!a) { showWindow(); notify(tr('没有这个户口'), tr('找不到「{name}」，用 accounthop --list 看看有哪些。', { name: cli.target })); return; }
    if (cli.yes) {
      const t = tasksNow(procs()).task;
      if (t && ownerIdOf(store) !== a.id) {
        notify(tr('没有切换'), tr('Codex 正在执行「{title}」，现在切会中断它。去掉 --yes 可以选择跑完再切。', { title: t.title || tr('未命名任务') }));
        leaveSoon();
        return;
      }
      switchFromMain(a.id, {}, { announce: true, source: 'cli' }).finally(() => { if (startup && !trayMode() && !win) quitApp(); });
      return;
    }
    showWindow();
    askSwitch(a.id);
    return;
  }
  if (startup && argv.includes('--hidden') && tray) return; // 托盘关着时 --hidden 无效，免得变成看不见的进程
  showWindow();
}

const cliArgs = parseCli(process.argv);
if (cliArgs && (cliArgs.list || cliArgs.help || cliArgs.doctor)) {
  // 只读，不需要主实例
  persistQuota = false;
  (async () => {
    if (cliArgs.help) process.stdout.write(help());
    else {
      await plat.ready().catch(() => {});
      await freshProcs().catch(() => {});
      process.stdout.write(cliArgs.doctor ? doctorText() + '\n' : '');
      if (cliArgs.list) printList();
    }
    plat.dispose();
    process.stdout.write('', () => app.exit(0));
  })();
} else if (!app.requestSingleInstanceLock()) {
  if (cliArgs && cliArgs.target) process.stdout.write(tr('已交给正在运行的切换器处理。') + '\n');
  app.quit();
} else {
  // 初始化（恢复中断的切换等）完成之前收到的第二次启动先排着，之后按顺序处理
  let initialized = false;
  const pendingArgs = [];
  app.on('second-instance', (_e, argv) => { if (initialized) handleArgs(argv); else pendingArgs.push(argv); });
  app.on('activate', () => { if (initialized) showWindow(); }); // Mac：点 Dock 图标
  app.whenReady().then(() => {
    applyLang();
    if (plat.name === 'darwin') {
      // Mac 的复制/粘贴快捷键要靠应用菜单
      Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
    }
    cleanTrash();
    plat.init();
    safe(recoverJournal);
    // Windows 要先查到 ChatGPT 装在哪，才知道数据目录在哪
    plat.ready().then(() => runExclusive(async () => recoverData())).catch(() => {});
    powerMonitor.on('suspend', () => { if (queue) queue.quietSince = null; });
    powerMonitor.on('resume', () => { if (queue) queue.quietSince = null; }); // 休眠唤醒后重新计时
    applyTray();
    applyShortcut();
    initialized = true;
    handleArgs(process.argv, true);
    for (const argv of pendingArgs.splice(0)) handleArgs(argv);
    setInterval(() => safe(checkReminders), 60000);
    setTimeout(() => safe(checkReminders), 10000);
    setInterval(() => { queueTick().catch(() => {}); }, 2000);
  });
  // 托盘关着时：关窗口就退出（切换/删除进行中会等它做完）
  app.on('window-all-closed', async () => {
    if (trayMode() && !quitting) return;
    while (busy) await sleep(200);
    if (!win) app.quit(); // 收尾期间用户又打开了窗口就不退出
  });
  // 任何来源的退出（菜单、注销/关机、app.quit）：窗口不再收到托盘；切换/删除进行中就等它做完再退
  app.on('before-quit', (e) => {
    quitting = true;
    if (busy) { e.preventDefault(); (async () => { while (busy) await sleep(200); app.quit(); })(); }
  });
  app.on('will-quit', () => { globalShortcut.unregisterAll(); plat.dispose(); });
}

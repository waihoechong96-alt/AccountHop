// macOS（官方 ChatGPT.app，bundle id com.openai.codex，Electron）。接口说明见 linux.js 开头。
// 只有一个数据目录（~/Library/Application Support/Codex），切换时整个目录换掉：
// 这样从 Dock/启动台点官方图标也永远是对的户口，不需要给 ChatGPT 传参数。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const I18N = require('../i18n');
const { tr } = I18N;

const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
const realOr = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const tildify = (p) => (p && p.startsWith(os.homedir()) ? '~' + p.slice(os.homedir().length) : p);
const HOME = os.homedir();
const APP_SUPPORT = path.join(HOME, 'Library', 'Application Support');
const AGENT_LABEL = 'com.accounthop.autostart';
const AGENT_FILE = path.join(HOME, 'Library', 'LaunchAgents', `${AGENT_LABEL}.plist`);
const MARK_LINE = '<!-- X-AccountHop=1 -->';
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ps 的 etime：[[dd-]hh:]mm:ss → 毫秒
function parseEtime(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(s).trim());
  if (!m) return null;
  return ((Number(m[1] || 0) * 24 + Number(m[2] || 0)) * 3600 + Number(m[3]) * 60 + Number(m[4])) * 1000;
}
// 两次 ps 的输出合并成 [{pid, ppid, uid, startMs, exe, args}]
// a: "pid ppid uid etime comm"（comm 是完整路径，可能带空格，放最后）；b: "pid args"
function parsePs(a, b, now = Date.now()) {
  const args = new Map();
  for (const line of String(b).split('\n')) {
    const m = /^\s*(\d+)\s(.*)$/.exec(line);
    if (m) args.set(Number(m[1]), m[2]);
  }
  const out = [];
  for (const line of String(a).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const el = parseEtime(m[4]);
    out.push({ pid, ppid: Number(m[2]), uid: Number(m[3]), startMs: el === null ? null : now - el, exe: m[5].trim(), args: args.get(pid) || '' });
  }
  return out;
}
// ps -E 的输出里取 CODEX_HOME 的值（环境变量接在参数后面，用“空格+变量名=”分隔）
function envValue(text, key) {
  const i = String(text).indexOf(` ${key}=`);
  if (i < 0) return null;
  const rest = text.slice(i + key.length + 2);
  const end = rest.search(/ [A-Za-z_][A-Za-z0-9_]*=/);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

function findApp() {
  const cands = [process.env.CHATGPT_APP, '/Applications/ChatGPT.app', path.join(HOME, 'Applications', 'ChatGPT.app'),
    '/Applications/Codex.app', path.join(HOME, 'Applications', 'Codex.app')].filter(Boolean);
  for (const cand of cands) {
    const appPath = realOr(cand); // 可能是符号链接（Homebrew 等）；ps 里看到的是真实路径
    const plistFile = path.join(appPath, 'Contents', 'Info.plist');
    const plist = safe(() => fs.readFileSync(plistFile, 'latin1'));
    if (!plist) continue;
    // 旧的原生版 ChatGPT（com.openai.chat）没有 Codex，不是我们要的（二进制 plist 里字符串也是原样存的）
    const isCodex = plist.includes('com.openai.codex') || fs.existsSync(path.join(appPath, 'Contents', 'Resources', 'codex'));
    if (!isCodex) continue;
    // XML 格式直接读；二进制格式用系统自带的 PlistBuddy
    const name = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1]
      || safe(() => execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable', plistFile], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim());
    const exe = path.join(appPath, 'Contents', 'MacOS', name || 'ChatGPT');
    if (!fs.existsSync(exe)) continue;
    return { appPath, exe };
  }
  return null;
}

function createPlatform({ codexHome, selfArgs = [] }) {
  let app = null, appAt = 0;
  const getApp = () => { if (Date.now() - appAt > 10000) { app = findApp(); appAt = Date.now(); } return app; };
  const uid = process.getuid();
  // 按“进程号 + 完整命令行”缓存（启动时间是用 etime 倒推的，每次算出来差一点，不能当键）
  const envCache = new Map(), cwdCache = new Map();
  const appCodex = new Set(); // 认出来过的 ChatGPT 的 Codex：ChatGPT 先退出后靠它认
  const keyOf = (p) => `${p.pid}:${p.args}`;
  const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, LC_ALL: 'C' } });

  function codexHomeOf(p) {
    const key = keyOf(p);
    if (!envCache.has(key)) envCache.set(key, safe(() => envValue(run('ps', ['-wwE', '-o', 'command=', '-p', String(p.pid)]), 'CODEX_HOME'), null) || path.join(HOME, '.codex'));
    return envCache.get(key);
  }
  function cwdOf(p) {
    const key = keyOf(p);
    if (!cwdCache.has(key)) cwdCache.set(key, safe(() => (run('lsof', ['-a', '-p', String(p.pid), '-d', 'cwd', '-Fn']).split('\n').find((l) => l.startsWith('n')) || '').slice(1) || null, null));
    return cwdCache.get(key);
  }

  function scanNow() {
    const a = getApp();
    const list = parsePs(run('ps', ['-axww', '-o', 'pid=,ppid=,uid=,etime=,comm=']), run('ps', ['-axww', '-o', 'pid=,args='])).filter((p) => p.uid === uid);
    const inApp = (exe) => a && exe.startsWith(a.appPath + '/');
    const isCodex = (exe) => /^codex/.test(path.basename(exe));
    const shared = realOr(codexHome);
    const chatgpt = [], codex = [], ext = new Map();
    for (const p of list) if (!p.exe.startsWith('/')) p.exe = p.args.split(' ')[0] || p.exe;
    // 主程序和它的 Helper（Frameworks 里）都算 ChatGPT；只有主程序不带 --type=
    const appPids = new Set();
    for (const p of list) {
      if (!inApp(p.exe) || isCodex(p.exe)) continue;
      chatgpt.push({ pid: p.pid, main: p.exe === a.exe && !p.args.includes('--type='), cmdline: p.args + ' ' });
      appPids.add(p.pid);
    }
    if (appCodex.size > 200) appCodex.clear();
    for (const p of list) {
      if (!isCodex(p.exe)) continue;
      // ChatGPT 的 Codex：在 App 里，或者是 ChatGPT 启动的（它也可能把 codex 放在别处运行）
      if (inApp(p.exe) || appPids.has(p.ppid) || appCodex.has(keyOf(p))) { appCodex.add(keyOf(p)); codex.push({ pid: p.pid, startMs: p.startMs }); continue; }
      if (realOr(codexHomeOf(p)) !== shared) continue;
      const cwd = cwdOf(p);
      const editor = /\/\.(vscode|cursor|windsurf)[^/]*\//.exec(p.exe);
      const where = cwd && cwd !== HOME ? (editor ? tr('项目 {p}', { p: tildify(cwd) }) : tr('目录 {p}', { p: tildify(cwd) })) : '';
      const label = (editor ? tr('VS Code 的 Codex 插件') : tr('终端里的 codex')) + (where ? tr('（{x}）', { x: where }) : '');
      const prev = ext.get(label);
      if (!prev) ext.set(label, { pid: p.pid, label, cwd, startMs: p.startMs, canFocus: false });
      else if (p.startMs && (!prev.startMs || p.startMs < prev.startMs)) prev.startMs = p.startMs;
    }
    if (envCache.size > 200) envCache.clear();
    if (cwdCache.size > 200) cwdCache.clear();
    return { chatgpt, codex, external: [...ext.values()], at: Date.now() };
  }
  let cache = null;
  const scan = () => { if (!cache || Date.now() - cache.at > 800) cache = scanNow(); return cache; };

  const openApp = (extra = []) => {
    const a = getApp();
    const result = { failed: null };
    if (!a) { result.failed = tr('没有找到 ChatGPT.app'); return result; }
    const child = spawn('open', ['-a', a.appPath, ...(extra.length ? ['--args', ...extra] : [])], { detached: true, stdio: 'ignore' });
    child.on('error', (e) => { result.failed = tr('无法启动 ChatGPT：{msg}', { msg: e.message }); });
    child.on('exit', (code) => { if (code) result.failed = tr('无法启动 ChatGPT（open 退出码 {code}）', { code }); });
    child.unref();
    return result;
  };
  // 打包后的切换器：用 open 启动整个 .app；开发时直接运行 electron
  const selfBundle = () => { const m = /^(.*?\.app)\/Contents\/MacOS\//.exec(process.execPath); return m ? m[1] : null; };

  return {
    name: 'darwin',
    dataMode: 'swap',
    caps: { takeover: false, cli: true, focusBlockers: false },
    get trayLabel() { return tr('菜单栏'); },
    trayHint: () => null,
    trayIcon: { px: 36, scale: 2 },
    get installHint() { return tr('未检测到 ChatGPT 桌面版（/Applications/ChatGPT.app），请先从 chatgpt.com 下载安装。安装后会自动检测。'); },
    installed: () => !!getApp(),
    ready: async () => {},
    defaultUserData: () => process.env.CHATGPT_USER_DATA || path.join(APP_SUPPORT, 'Codex'),
    scan,
    fresh: async () => (cache = scanNow()),
    async kill(pid, force) { try { process.kill(pid, force ? 'SIGKILL' : 'SIGTERM'); } catch {} },
    launch: ({ extra = [] } = {}) => openApp(extra),
    async focusProcess(pid) {
      if (!(cache?.chatgpt || []).some((p) => p.pid === pid)) return false;
      openApp();
      return true;
    },
    activateWindow() { safe(() => require('electron').app.focus({ steal: true })); },
    init() {},
    trayAvailable: () => true,
    dispose() {},
    setAutostart(on) {
      const isOurs = safe(() => fs.readFileSync(AGENT_FILE, 'utf8').split('\n').some((l) => l.trim() === MARK_LINE), false);
      if (!on) { if (isOurs) fs.unlinkSync(AGENT_FILE); return; }
      if (fs.existsSync(AGENT_FILE) && !isOurs) throw new Error(tr('已经有一个自定义的 {path}，没有覆盖它。', { path: tildify(AGENT_FILE) }));
      const b = selfBundle();
      const prog = b ? ['/usr/bin/open', '-g', '-a', b, '--args', '--hidden'] : [process.execPath, ...selfArgs, '--hidden']; // -g：开机时不抢焦点
      const text = ['<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        MARK_LINE,
        '<plist version="1.0">', '<dict>',
        `  <key>Label</key><string>${AGENT_LABEL}</string>`,
        '  <key>ProgramArguments</key>', '  <array>', ...prog.map((s) => `    <string>${xml(s)}</string>`), '  </array>',
        '  <key>RunAtLoad</key><true/>',
        '  <key>ProcessType</key><string>Interactive</string>',
        '</dict>', '</plist>', ''].join('\n');
      fs.mkdirSync(path.dirname(AGENT_FILE), { recursive: true });
      const tmp = `${AGENT_FILE}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, text, { mode: 0o644 });
      fs.renameSync(tmp, AGENT_FILE);
    },
    setTakeover() { throw new Error(tr('Mac 上不需要：切换时整个数据目录都换掉了，从官方图标打开也是对的户口。')); },
    doctor() {
      const a = getApp();
      const others = safe(() => fs.readdirSync(APP_SUPPORT).filter((n) => /codex|chatgpt/i.test(n)), []);
      return [
        tr('ChatGPT.app：{v}', { v: a ? tr('{path}（主程序 {exe}）', { path: tildify(a.appPath), exe: path.basename(a.exe) }) : tr('没找到') }),
        tr('Application Support 里相关的目录：{list}', { list: others.join(tr('、')) || tr('（无）') }),
        tr('切换器自己：{path}', { path: selfBundle() ? tildify(selfBundle()) : process.execPath }),
      ];
    },
  };
}

module.exports = { createPlatform, parsePs, parseEtime, envValue };

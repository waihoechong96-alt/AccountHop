// 端到端测试 Linux 的切换方式（每个户口自己的 --user-data-dir）：用假的 ChatGPT（fake-chatgpt.c）跑真实的 main.js。
// 全部在一个临时目录里：假的 CODEX_HOME、XDG 目录和登录文件，不碰真正的 ChatGPT 和 ~/.codex。
// 运行：test/e2e/run-swap.sh
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = process.env.E2E_ROOT;
const UD = path.join(ROOT, 'ud');
const CODEX = process.env.CODEX_HOME;
const LIVE = path.join(process.env.XDG_CONFIG_HOME, 'Codex');
const AUTH = path.join(CODEX, 'auth.json');
const pd = (id) => path.join(UD, 'profiles', id, 'user-data');
const stash = (id) => path.join(UD, 'profiles', id, 'auth.json');
app.setPath('userData', UD);

const fakeAuth = (who) => JSON.stringify({ tokens: { id_token: `x.${Buffer.from(JSON.stringify({ sub: who })).toString('base64url')}.y`, account_id: 'ws' } });
const whoOf = (file) => { try { const t = JSON.parse(fs.readFileSync(file, 'utf8')).tokens.id_token; return JSON.parse(Buffer.from(t.split('.')[1], 'base64url')).sub; } catch { return null; } };
const marker = (dir) => { try { return fs.readFileSync(path.join(dir, '.accounthop-account'), 'utf8').trim(); } catch { return fs.existsSync(dir) ? '(无标记)' : '(不存在)'; } };
const tags = (dir) => { try { return fs.readdirSync(dir).filter((f) => f.startsWith('tag-')).sort().join(','); } catch { return '(不存在)'; } };
const tag = (dir, t) => fs.writeFileSync(path.join(dir, `tag-${t}`), t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const storeNow = () => JSON.parse(fs.readFileSync(path.join(UD, 'accounts.json'), 'utf8'));

// 初始：三个户口；默认户口的登录在 ~/.codex，A 的登录收着，B 没登录过。官方数据目录还不存在（ChatGPT 从没打开过）
fs.mkdirSync(path.dirname(stash('sa')), { recursive: true });
fs.mkdirSync(CODEX, { recursive: true });
fs.writeFileSync(AUTH, fakeAuth('user-default'));
fs.writeFileSync(stash('sa'), fakeAuth('user-A'));
fs.writeFileSync(path.join(UD, 'accounts.json'), JSON.stringify({
  accounts: [{ id: 'default', name: '默认' }, { id: 'sa', name: 'A' }, { id: 'sb', name: 'B' }],
  lastId: 'default', settings: { tray: false, notify: false, shortcut: '' },
}));

// 可以让某次改名失败（模拟 Windows 上文件被占用）
const realRename = fs.renameSync;
let failRename = null; // (src, dst) => 错误码 或 null
fs.renameSync = function (src, dst) {
  const code = failRename && failRename(String(src), String(dst));
  if (code) { const e = new Error(`${code}: 模拟失败 ${src}`); e.code = code; throw e; }
  return realRename.call(this, src, dst);
};

require('../../main.js');

let failed = 0;
const log = (...a) => console.log('[E2E]', ...a);
async function step(name, fn) {
  try { await fn(); log('✔', name); } catch (e) { failed++; log('✘', name, '→', e.message.replace(/\n/g, ' ')); }
}

app.whenReady().then(() => setTimeout(async () => {
  const win = BrowserWindow.getAllWindows()[0];
  const api = (js) => win.webContents.executeJavaScript(js);
  const sw = (id, opts = {}) => api(`window.api.switchTo(${JSON.stringify(id)}, ${JSON.stringify(opts)})`);
  const running = async () => (await api('window.api.state()')).runningIds || [];
  const hasLock = (dir) => { try { fs.lstatSync(path.join(dir, 'SingletonLock')); return true; } catch { return false; } };
  const quitAll = async () => {
    for (const p of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
      try { if (fs.readlinkSync(`/proc/${p}/exe`) === process.env.CHATGPT_BIN) process.kill(Number(p), 'SIGTERM'); } catch {}
    }
    await sleep(500);
  };

  await step('1 默认 → A → B → 默认：各用自己的数据目录，登录跟着换', async () => {
    assert.deepStrictEqual(await sw('default'), { ok: true });
    assert.deepStrictEqual(await running(), ['default']);
    assert.ok(hasLock(LIVE));
    assert.deepStrictEqual(await sw('sa'), { ok: true });
    assert.deepStrictEqual(await running(), ['sa']);
    assert.ok(hasLock(pd('sa')));
    assert.ok(!hasLock(LIVE));
    assert.strictEqual(whoOf(AUTH), 'user-A');
    assert.deepStrictEqual(await sw('sb'), { ok: true });
    assert.deepStrictEqual(await running(), ['sb']);
    assert.deepStrictEqual(await sw('default'), { ok: true });
    assert.strictEqual(whoOf(AUTH), 'user-default');
    assert.strictEqual(whoOf(stash('sa')), 'user-A');
    assert.ok(!fs.existsSync(path.join(LIVE, '.accounthop-account'))); // 这个模式不写标记
  });

  await step('2 点正在运行的户口：不重启、不删它的锁', async () => {
    const lock = fs.readlinkSync(path.join(LIVE, 'SingletonLock'));
    assert.deepStrictEqual(await sw('default'), { ok: true });
    assert.strictEqual(fs.readlinkSync(path.join(LIVE, 'SingletonLock')), lock);
  });

  await step('3 强杀后留下的旧锁会被清掉，能重新打开', async () => {
    for (const p of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
      try { if (fs.readlinkSync(`/proc/${p}/exe`) === process.env.CHATGPT_BIN) process.kill(Number(p), 'SIGKILL'); } catch {}
    }
    await sleep(500);
    assert.ok(hasLock(LIVE)); // 强杀留下的旧锁
    assert.deepStrictEqual(await sw('default'), { ok: true });
    assert.deepStrictEqual(await running(), ['default']);
  });

  await quitAll();
  log(failed ? `${failed} 项失败` : '全部通过');
  app.exit(failed ? 1 : 0);
}, 1500));

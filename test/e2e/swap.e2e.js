// 端到端测试 swap 模式（Mac/Windows 的切换方式）：在 Linux 上用假的 ChatGPT（fake-chatgpt.c）跑真实的 main.js。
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
  const state = () => api('window.api.state()');
  const running = async () => (await state()).runningIds || [];
  // 模拟用户从 Dock/开始菜单直接打开官方 ChatGPT（不经过切换器）
  const { spawn } = require('child_process');
  const openOfficial = async () => { spawn(process.env.CHATGPT_BIN, [], { detached: true, stdio: 'ignore' }).unref(); await sleep(500); };
  const quitOfficial = async () => {
    for (const p of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
      try { if (fs.readlinkSync(`/proc/${p}/exe`) === process.env.CHATGPT_BIN) process.kill(Number(p), 'SIGTERM'); } catch {}
    }
    await sleep(500);
  };

  await step('1 切换器先开、ChatGPT 从没打开过：之后从官方图标打开的数据归默认户口（不被当成不认识的）', async () => {
    assert.strictEqual(fs.existsSync(LIVE), false);
    await openOfficial();
    tag(LIVE, 'default');
    await quitOfficial();
    const r = await sw('sa');
    assert.deepStrictEqual(r, { ok: true });
    assert.strictEqual(marker(pd('default')), 'default');
    assert.strictEqual(tags(pd('default')), 'tag-default');
    assert.strictEqual(marker(LIVE), 'sa');
    assert.strictEqual(whoOf(AUTH), 'user-A');
    assert.strictEqual(whoOf(stash('default')), 'user-default');
    assert.deepStrictEqual(fs.readdirSync(UD).filter((f) => f.startsWith('user-data-unknown')), []);
    tag(LIVE, 'A');
  });

  await step('2 A → 默认 → B（B 第一次用）→ A：每份数据跟着自己的户口', async () => {
    assert.deepStrictEqual(await sw('default'), { ok: true });
    assert.strictEqual(tags(LIVE), 'tag-default');
    assert.strictEqual(tags(pd('sa')), 'tag-A');
    assert.deepStrictEqual(await sw('sb'), { ok: true });
    assert.strictEqual(marker(LIVE), 'sb');
    tag(LIVE, 'B');
    assert.deepStrictEqual(await sw('sa'), { ok: true });
    assert.strictEqual(tags(LIVE), 'tag-A');
    assert.strictEqual(tags(pd('sb')), 'tag-B');
    assert.deepStrictEqual(await running(), ['sa']);
  });

  await step('3 换数据目录时移入失败：原来的目录搬回去，登录不动，可以再切', async () => {
    failRename = (src, dst) => (src === pd('default') && dst === LIVE ? 'EIO' : null);
    const r = await sw('default');
    failRename = null;
    assert.strictEqual(r.ok, false);
    assert.strictEqual(marker(LIVE), 'sa');
    assert.strictEqual(tags(LIVE), 'tag-A');
    assert.strictEqual(storeNow().dataOwner, 'sa');
    assert.strictEqual(whoOf(AUTH), 'user-A');
    assert.strictEqual(tags(pd('default')), 'tag-default');
    assert.deepStrictEqual(await sw('default'), { ok: true });
    assert.strictEqual(tags(LIVE), 'tag-default');
    assert.strictEqual(whoOf(AUTH), 'user-default');
  });

  await step('4 数据换好了、换登录失败：提示没切完，再点一次修好', async () => {
    failRename = (src) => (src === AUTH ? 'EIO' : null);
    const r = await sw('sa');
    failRename = null;
    assert.strictEqual(r.ok, false);
    assert.strictEqual(marker(LIVE), 'sa');
    assert.strictEqual(whoOf(AUTH), 'user-default');
    const s = await state();
    assert.ok(/上次切换没完成/.test(s.warning || ''), `warning=${s.warning}`);
    assert.deepStrictEqual(await sw('sa'), { ok: true });
    assert.strictEqual(whoOf(AUTH), 'user-A');
    assert.ok(!/上次切换没完成/.test((await state()).warning || ''));
  });

  await step('5 Windows 杀毒软件短暂占用文件：保存和换登录会重试成功', async () => {
    let n = 0;
    failRename = (src) => ((src.endsWith('accounts.json.tmp') || src === AUTH) && n++ < 4 ? 'EBUSY' : null);
    assert.deepStrictEqual(await sw('default'), { ok: true });
    failRename = null;
    assert.ok(n >= 4);
    assert.strictEqual(whoOf(AUTH), 'user-default');
    assert.strictEqual(tags(LIVE), 'tag-default');
  });

  await step('6 搬走一半时崩溃，之后从官方图标打开了新目录：不算到旧主人头上，旧数据原样保留', async () => {
    // 模拟：默认的数据已经搬回 profiles/default，还没把 A 的搬进来就出事了（搬回去也失败）
    failRename = (src, dst) => (dst === LIVE ? 'EIO' : null);
    const r = await sw('sa');
    failRename = null;
    assert.strictEqual(r.ok, false);
    assert.strictEqual(fs.existsSync(LIVE), false);
    assert.strictEqual(storeNow().dataOwner, null);
    assert.strictEqual(whoOf(AUTH), 'user-default');
    await openOfficial(); // 用户从官方图标打开：ChatGPT 新建了一个空目录（登录还是默认户口的）
    await quitOfficial();
    assert.deepStrictEqual(await sw('sa'), { ok: true });
    assert.strictEqual(tags(pd('default')), 'tag-default'); // 默认户口真正的数据没被盖掉
    assert.strictEqual(tags(LIVE), 'tag-A');
    const unknown = fs.readdirSync(UD).filter((f) => f.startsWith('user-data-unknown'));
    assert.strictEqual(unknown.length, 1);
    assert.deepStrictEqual(await sw('default'), { ok: true });
    assert.strictEqual(tags(LIVE), 'tag-default');
  });

  await step('7 删除正在用的户口；之后从官方图标打开的目录不算到别人头上', async () => {
    assert.deepStrictEqual(await sw('sb'), { ok: true });
    assert.deepStrictEqual(await api("window.api.remove('sb')"), { ok: true });
    assert.strictEqual(fs.existsSync(pd('sb')), false);
    assert.strictEqual(storeNow().dataOwner, null);
    await openOfficial();
    await quitOfficial();
    assert.deepStrictEqual(await sw('default'), { ok: true });
    assert.strictEqual(tags(LIVE), 'tag-default');
    assert.strictEqual(whoOf(AUTH), 'user-default');
    assert.strictEqual(fs.readdirSync(UD).filter((f) => f.startsWith('user-data-unknown')).length, 2);
  });

  await step('8 诊断信息里没有登录内容', async () => {
    const d = await api('window.api.doctor()');
    assert.ok(d.includes('整个数据目录换掉'), d);
    assert.ok(!/user-default|user-A|id_token/.test(d));
  });

  await quitOfficial();
  log(failed ? `${failed} 项失败` : '全部通过');
  app.exit(failed ? 1 : 0);
}, 1500));

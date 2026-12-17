// 端到端测试中英文：英文系统 + 设置「跟随系统」时整个窗口是英文；在设置里切到中文 / English / 跟随系统，界面马上跟着变。
// 运行：test/e2e/run-e2e.sh（这一项用 LANG=en_US.UTF-8 启动）
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = process.env.E2E_ROOT;
const UD = path.join(ROOT, 'ud');
app.setPath('userData', UD);
fs.mkdirSync(UD, { recursive: true });
fs.mkdirSync(process.env.CODEX_HOME, { recursive: true });
fs.writeFileSync(path.join(UD, 'accounts.json'), JSON.stringify({
  accounts: [{ id: 'default', name: '默认户口' }, { id: 'aa', name: 'Work' }],
  lastId: 'default', settings: { tray: false, notify: false, shortcut: '', lang: 'auto' },
}));

require('../../main.js');

let failed = 0;
const log = (...a) => console.log('[E2E]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function step(name, fn) {
  try { await fn(); log('✔', name); } catch (e) { failed++; log('✘', name, '→', e.message.replace(/\n/g, ' ')); }
}

// 窗口里所有文字（含隐藏的面板）和 title / aria-label / placeholder 里的中文；data-no-tr 的（语言选项本身）除外
const CJK_SCAN = `(() => {
  const CJK = /[\\u4e00-\\u9fff]/, out = [];
  const skip = (el) => !!el?.closest('[data-no-tr], script, style');
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) if (!skip(n.parentElement) && CJK.test(n.nodeValue)) out.push(n.nodeValue.trim());
  for (const el of document.querySelectorAll('[title], [aria-label], [placeholder]'))
    for (const a of ['title', 'aria-label', 'placeholder']) { const v = el.getAttribute(a); if (v && !skip(el) && CJK.test(v)) out.push(a + '=' + v); }
  if (CJK.test(document.title)) out.push('title:' + document.title);
  return out;
})()`;

app.whenReady().then(() => setTimeout(async () => {
  const win = BrowserWindow.getAllWindows()[0];
  const js = (code) => win.webContents.executeJavaScript(code);
  const text = (id) => js(`document.getElementById(${JSON.stringify(id)}).textContent.trim()`);
  const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const shot = async (name) => fs.writeFileSync(path.join(ROOT, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  const storeLang = () => JSON.parse(fs.readFileSync(path.join(UD, 'accounts.json'), 'utf8')).settings.lang;
  const pickLang = async (l) => { await click(`#langSeg button[data-lang="${l}"]`); await sleep(400); };

  await step('1 英文系统 + 跟随系统：整个窗口是英文，默认户口也显示英文名', async () => {
    assert.strictEqual((await js('window.api.state()')).lang, 'en');
    assert.deepStrictEqual(await js(CJK_SCAN), []);
    assert.strictEqual(await js('document.title'), 'AccountHop');
    assert.strictEqual(await js('document.documentElement.lang'), 'en-US');
    assert.strictEqual(await text('summary'), 'Not running');
    assert.ok((await js("document.getElementById('list').textContent")).includes('Default account'));
    await shot('en-main');
  });

  await step('2 英文：确认弹窗、搜索、统计、设置面板都没有中文', async () => {
    await js("document.querySelectorAll('#list li')[1].click()");
    await sleep(300);
    assert.strictEqual(await text('mTitle'), 'Switch to "Work"?');
    assert.deepStrictEqual(await js(CJK_SCAN), []);
    await shot('en-modal');
    await click('#mCancel');
    for (const b of ['btnSearch', 'btnStats', 'btnSettings']) {
      await click('#' + b);
      await sleep(500);
      assert.deepStrictEqual(await js(CJK_SCAN), [], b);
    }
    await shot('en-settings');
  });

  await step('3 英文：主进程回的错误、诊断信息也是英文', async () => {
    assert.deepStrictEqual(await js("window.api.add('')"), { ok: false, error: 'The name cannot be empty' });
    const d = await js('window.api.doctor()');
    assert.ok(!/[一-鿿]/.test(d.replace(/默认户口/g, '')), d);
    assert.ok(d.includes('Switch method:'), d);
  });

  await step('4 设置里选「中文」：马上变中文，记到设置里', async () => {
    await pickLang('zh');
    assert.strictEqual(storeLang(), 'zh');
    assert.strictEqual(await js('document.title'), '户口切换 AccountHop');
    assert.strictEqual(await text('summary'), '未运行');
    assert.ok((await js("document.getElementById('list').textContent")).includes('默认户口'));
    assert.strictEqual(await js("document.querySelector('#langSeg .accent').dataset.lang"), 'zh');
    assert.deepStrictEqual(await js("window.api.add('')"), { ok: false, error: '名称不能为空' });
    await shot('zh-settings');
  });

  await step('5 再选 English、跟随系统：都变回英文；跟随系统记成 auto', async () => {
    await pickLang('en');
    assert.strictEqual(storeLang(), 'en');
    assert.strictEqual(await text('summary'), 'Not running');
    assert.deepStrictEqual(await js(CJK_SCAN), []);
    await pickLang('zh');
    await pickLang('auto');
    assert.strictEqual(storeLang(), 'auto');
    assert.strictEqual(await text('summary'), 'Not running');
    assert.deepStrictEqual(await js(CJK_SCAN), []);
  });

  log(failed ? `${failed} 项失败` : '全部通过');
  app.exit(failed ? 1 : 0);
}, 1500));

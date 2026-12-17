// 中英文：每一句要显示的中文都要有英文，占位符要对得上，代码里不能漏掉没包 tr() 的中文
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const I18N = require('../i18n');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const CJK = /[一-鿿]/;
const JS_FILES = ['main.js', 'codex-data.js', 'platform/index.js', 'platform/linux.js', 'platform/darwin.js', 'platform/win32.js'];
// 产品名和固定的文件名：两种语言都一样
const BRAND_LINES = [/'户口切换 AccountHop(\.lnk)?'/, /'Name=户口切换 AccountHop'/, /name: '默认户口'/, /a\.name === '默认户口'/];

function scriptOf(html) {
  const a = html.indexOf('<script>\n(() =>');
  return html.slice(a, html.indexOf('</script>', a));
}
function unescapeJs(s) { return s.replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/\\\\/g, '\\'); }

function codeKeys(src) {
  const keys = new Set();
  for (const m of src.matchAll(/\btr\(\s*'((?:[^'\\]|\\.)*)'/g)) keys.add(unescapeJs(m[1]));
  for (const m of src.matchAll(/\btr\(\s*`([^`$]*)`/g)) keys.add(m[1]);
  return keys;
}

// HTML 里写死的文字和 title / aria-label / placeholder（data-no-tr 的不翻译）
function staticKeys(html) {
  const body = html.slice(html.indexOf('<body'), html.indexOf('<script'));
  const keys = new Set();
  const noTr = body.replace(/<([a-z0-9]+)[^>]*data-no-tr[^>]*>[^<]*<\/\1>/g, '');
  for (const m of noTr.matchAll(/>([^<>]+)</g)) { const t = m[1].trim(); if (CJK.test(t)) keys.add(t); }
  for (const m of noTr.matchAll(/\s(?:title|aria-label|placeholder)="([^"]*)"/g)) if (CJK.test(m[1])) keys.add(m[1]);
  return keys;
}

function leftovers(file, src) {
  let s = src.replace(/\btr\(\s*'(?:[^'\\]|\\.)*'/g, "tr(''").replace(/\btr\(\s*`[^`]*`/g, 'tr(``');
  s = s.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  s.split('\n').forEach((line, i) => {
    const code = line.replace(/(^|[\s;,)}])\/\/.*$/, '$1').replace(/^\s*#.*$/, '');
    if (CJK.test(code) && !BRAND_LINES.some((re) => re.test(code))) out.push(`${file}:${i + 1}: ${code.trim().slice(0, 120)}`);
  });
  return out;
}

const html = read('index.html');
const used = new Set();
for (const f of JS_FILES) for (const k of codeKeys(read(f))) used.add(k);
for (const k of codeKeys(scriptOf(html))) used.add(k);
for (const k of staticKeys(html)) used.add(k);

test('每句中文都有英文', () => {
  const missing = [...used].filter((k) => !Object.hasOwn(I18N.EN, k));
  assert.deepStrictEqual(missing, []);
});

test('英文里的占位符和中文一样', () => {
  const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const bad = Object.entries(I18N.EN).filter(([zh, en]) => ph(zh) !== ph(en)).map(([zh]) => zh);
  assert.deepStrictEqual(bad, []);
});

test('英文里没有中文，词典里没有用不到的', () => {
  assert.deepStrictEqual(Object.entries(I18N.EN).filter(([, en]) => CJK.test(en)).map(([zh]) => zh), []);
  assert.deepStrictEqual(Object.keys(I18N.EN).filter((k) => !used.has(k)), []);
});

test('代码里没有漏掉没翻译的中文', () => {
  const out = [];
  for (const f of JS_FILES) out.push(...leftovers(f, read(f)));
  out.push(...leftovers('index.html<script>', scriptOf(html)));
  assert.deepStrictEqual(out, []);
});

test('语言选择：设置优先，否则跟系统；切换后 tr 跟着变', () => {
  assert.strictEqual(I18N.resolve('zh', ['en-US']), 'zh');
  assert.strictEqual(I18N.resolve('en', ['zh-CN']), 'en');
  assert.strictEqual(I18N.resolve('auto', ['zh-TW', 'en']), 'zh');
  assert.strictEqual(I18N.resolve('auto', ['', 'en_US.UTF-8']), 'en');
  assert.strictEqual(I18N.resolve('auto', []), 'en');
  try {
    I18N.setLang('en');
    assert.strictEqual(I18N.tr('切换到「{name}」？', { name: '工作' }), 'Switch to "工作"?');
    assert.strictEqual(I18N.tr('关闭|关掉快捷键'), 'Turn off');
    assert.strictEqual(I18N.tr('一句没有翻译的话'), '一句没有翻译的话');
    I18N.setLang('zh');
    assert.strictEqual(I18N.tr('关闭|关掉快捷键'), '关闭');
    assert.strictEqual(I18N.tr('切换到「{name}」？', { name: '工作' }), '切换到「工作」？');
  } finally { I18N.setLang('zh'); }
});

if (process.env.I18N_LIST) process.stdout.write(JSON.stringify([...used].filter((k) => !Object.hasOwn(I18N.EN, k)), null, 1) + '\n');

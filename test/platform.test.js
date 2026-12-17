// Mac/Windows 平台代码里能在 Linux 上测的部分：解析 ps 输出、分类 Windows 进程、和常驻 PowerShell 的问答协议。
// 运行：cd test && ELECTRON_RUN_AS_NODE=1 ../node_modules/electron/dist/electron --test platform.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const darwin = require('../platform/darwin');
const win32 = require('../platform/win32');
const { desktopQuote } = require('../platform/linux');

test('etime 解析', () => {
  assert.strictEqual(darwin.parseEtime('00:05'), 5000);
  assert.strictEqual(darwin.parseEtime('01:02:03'), 3723000);
  assert.strictEqual(darwin.parseEtime('2-01:00:00'), (49 * 3600) * 1000);
  assert.strictEqual(darwin.parseEtime('bad'), null);
});

test('Mac ps 输出：路径带空格、参数带空格', () => {
  const a = [
    '  501     1   501    10:00 /Applications/ChatGPT.app/Contents/MacOS/ChatGPT',
    '  502   501   501    09:59 /Applications/ChatGPT.app/Contents/Frameworks/ChatGPT Helper (Renderer).app/Contents/MacOS/ChatGPT Helper (Renderer)',
    '  503   501   501    09:58 /Applications/ChatGPT.app/Contents/Resources/codex',
    '  600     1   501    05:00 /Users/u/.vscode/extensions/openai.chatgpt-1.2/bin/macos-aarch64/codex',
    '  700     1     0    05:00 /usr/sbin/somethingroot',
  ].join('\n');
  const b = [
    '  501 /Applications/ChatGPT.app/Contents/MacOS/ChatGPT',
    '  502 /Applications/ChatGPT.app/Contents/Frameworks/ChatGPT Helper (Renderer).app/Contents/MacOS/ChatGPT Helper (Renderer) --type=renderer --user-data-dir=/Users/u/Library/Application Support/Codex',
    '  503 /Applications/ChatGPT.app/Contents/Resources/codex app-server',
    '  600 /Users/u/.vscode/extensions/openai.chatgpt-1.2/bin/macos-aarch64/codex app-server',
  ].join('\n');
  const now = 1_000_000_000;
  const list = darwin.parsePs(a, b, now);
  assert.strictEqual(list.length, 5);
  assert.deepStrictEqual(list[1].exe, '/Applications/ChatGPT.app/Contents/Frameworks/ChatGPT Helper (Renderer).app/Contents/MacOS/ChatGPT Helper (Renderer)');
  assert.ok(list[1].args.includes('--type=renderer'));
  assert.strictEqual(list[0].startMs, now - 600000);
  assert.strictEqual(list[4].uid, 0);
});

test('ps -E 里取 CODEX_HOME', () => {
  assert.strictEqual(darwin.envValue('/x/codex app-server PATH=/usr/bin CODEX_HOME=/Users/u/My Codex HOME=/Users/u', 'CODEX_HOME'), '/Users/u/My Codex');
  assert.strictEqual(darwin.envValue('/x/codex PATH=/usr/bin CODEX_HOME=/a/b', 'CODEX_HOME'), '/a/b');
  assert.strictEqual(darwin.envValue('/x/codex PATH=/usr/bin', 'CODEX_HOME'), null);
});

test('Windows 进程分类', () => {
  const LA = (process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'));
  const app = { exe: 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe', location: 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1_x64__2p2nqsd0c76g0' };
  const list = [
    { pid: 10, ppid: 1, name: 'ChatGPT.exe', exe: app.exe, cmd: '"' + app.exe + '"', start: 100 },
    { pid: 11, ppid: 10, name: 'ChatGPT.exe', exe: app.exe, cmd: '"' + app.exe + '" --type=renderer', start: 101 },
    { pid: 12, ppid: 10, name: 'codex.exe', exe: path.win32.join(LA, 'OpenAI', 'Codex', 'bin', 'abc', 'codex.exe'), cmd: 'codex.exe app-server', start: 102 },
    // ChatGPT 已退出、子进程还在：靠路径认出来
    { pid: 13, ppid: 999, name: 'codex.exe', exe: path.win32.join(LA, 'OpenAI', 'Codex', 'bin', 'abc', 'codex.exe'), cmd: 'codex.exe app-server', start: 103 },
    { pid: 20, ppid: 5, name: 'codex.exe', exe: 'C:\\Users\\u\\.vscode\\extensions\\openai.chatgpt-1\\bin\\windows-x86_64\\codex.exe', cmd: 'codex.exe app-server', start: 200 },
    { pid: 21, ppid: 5, name: 'codex-x86_64-pc-windows-msvc.exe', exe: 'C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\vendor\\codex-x86_64-pc-windows-msvc.exe', cmd: 'codex', start: 150 },
    { pid: 22, ppid: 5, name: 'codex.exe', exe: 'C:\\Users\\u\\AppData\\Roaming\\npm\\codex.exe', cmd: 'codex', start: 120 },
    // 别的程序也叫 ChatGPT.exe（不在商店包目录里）：不算
    { pid: 30, ppid: 1, name: 'ChatGPT.exe', exe: 'C:\\Other\\ChatGPT.exe', cmd: 'x', start: 1 },
  ];
  const r = win32.classify(list, app);
  assert.deepStrictEqual(r.chatgpt.map((p) => [p.pid, p.main]), [[10, true], [11, false]]);
  assert.deepStrictEqual(r.codex.map((p) => p.pid), [12, 13]);
  assert.deepStrictEqual(r.external.map((p) => [p.label, p.pid, p.startMs]), [['VS Code 的 Codex 插件', 20, 200], ['终端里的 codex', 21, 120]]);
  // 还没查到安装位置时：按名字认
  assert.strictEqual(win32.classify(list, null).chatgpt.length, 3);
});

test('Windows：商店更新后版本号变了也认得出；重定向到包目录的 codex 算 ChatGPT 的', () => {
  const LA = (process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'));
  const app = { exe: 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1.0.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe', location: 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1.0.0_x64__2p2nqsd0c76g0', family: 'OpenAI.Codex_2p2nqsd0c76g0' };
  const newExe = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.2.0.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe';
  assert.ok(win32.inPackage(newExe.toLowerCase(), app));
  assert.ok(!win32.inPackage('c:\\program files\\windowsapps\\other.app_1.0_x64__2p2nqsd0c76g0\\chatgpt.exe', app));
  assert.ok(!win32.inPackage('c:\\program files\\windowsapps\\openai.codex_1.0_x64__otherpublisher\\chatgpt.exe', app));
  const virt = path.win32.join(LA, 'Packages', app.family, 'LocalCache', 'Local', 'OpenAI', 'Codex', 'bin', 'h', 'codex.exe');
  const r = win32.classify([
    { pid: 10, ppid: 1, name: 'ChatGPT.exe', exe: newExe, cmd: 'x', start: 1 },
    { pid: 12, ppid: 999, name: 'codex.exe', exe: virt, cmd: 'codex.exe app-server', start: 2 },
  ], app);
  assert.deepStrictEqual(r.chatgpt.map((p) => p.pid), [10]);
  assert.deepStrictEqual(r.codex.map((p) => p.pid), [12]);
  assert.strictEqual(r.external.length, 0);
  // 父进程是 ChatGPT 时认出来过：ChatGPT 退出后、路径又认不出时也还算它的
  const seen = new Set();
  const odd = { pid: 13, ppid: 10, name: 'codex.exe', exe: 'D:\\x\\codex.exe', cmd: 'codex', start: 3 };
  assert.strictEqual(win32.classify([{ pid: 10, ppid: 1, name: 'ChatGPT.exe', exe: newExe, cmd: 'x', start: 1 }, odd], app, seen).codex.length, 1);
  assert.strictEqual(win32.classify([{ ...odd, ppid: 999 }], app, seen).codex.length, 1);
  assert.strictEqual(win32.classify([{ ...odd, ppid: 999 }], app, new Set()).external.length, 1);
});

test('PowerShell 脚本只用单行回答、带编号、UTF-8 输出、只看自己的会话', () => {
  assert.ok(win32.PS_SCRIPT.includes("$w8.WriteLine($id + '|' + ($out -replace \"[\\r\\n]\", ''))"));
  assert.ok(win32.PS_SCRIPT.includes('ConvertTo-Json -InputObject $r'));
  assert.ok(win32.PS_SCRIPT.includes('New-Object Text.UTF8Encoding $false'));
  assert.ok(win32.PS_SCRIPT.includes('SessionId=$sid'));
});

test('Windows 常驻查询：问答对得上、并发合并、进程挂了能重开', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fakeps-'));
  const script = path.join(dir, 'fakeps.js');
  const counter = path.join(dir, 'count');
  fs.writeFileSync(script, `
    const fs = require('fs');
    let n = 0;
    require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const k = line.indexOf('|'); const id = line.slice(0, k); const l = line.slice(k + 1);
      n++; fs.appendFileSync(${JSON.stringify(counter)}, l + '\\n');
      if (l === 'app') return process.stdout.write(id + '|' + JSON.stringify({ name: 'OpenAI.Codex', family: 'OpenAI.Codex_x', location: 'C:\\\\WA\\\\OpenAI.Codex_x', exe: 'C:\\\\WA\\\\OpenAI.Codex_x\\\\app\\\\ChatGPT.exe', appIds: ['App'] }) + '\\n');
      if (l === 'procs|ChatGPT.exe') {
        if (n === 3) process.exit(1); // 第三个请求时挂掉
        setTimeout(() => process.stdout.write(id + '|' + JSON.stringify([{ pid: 7, ppid: 1, name: 'ChatGPT.exe', exe: 'C:\\\\WA\\\\OpenAI.Codex_x\\\\app\\\\ChatGPT.exe', cmd: 'x', start: 5 }]) + '\\n'), 50);
      }
    });`);
  process.env.SWITCHER_PS = process.execPath;
  process.env.SWITCHER_PS_ARGS = JSON.stringify([script]);
  // win32 实现会 require('electron') 拿 app/shell：Node 模式下拿不到，用不到的部分不影响
  const p = win32.createPlatform({ appDir: dir });
  try {
    assert.strictEqual(p.installed(), true); // 还没查到时不报“没装”
    await p.ready();
    assert.strictEqual(p.installed(), true);
    // 两个并发的现查只发一次请求
    const [a, b] = await Promise.all([p.fresh(), p.fresh()]);
    assert.strictEqual(a, b);
    assert.deepStrictEqual(a.chatgpt.map((x) => x.pid), [7]);
    assert.strictEqual(p.scan().chatgpt[0].pid, 7);
    // 第三个请求让假 PowerShell 退出：这次失败，下次自动重开
    await assert.rejects(p.fresh());
    const c = await p.fresh();
    assert.deepStrictEqual(c.chatgpt.map((x) => x.pid), [7]);
    const lines = fs.readFileSync(counter, 'utf8').trim().split('\n');
    // 重开后不用再查一次安装位置
    assert.deepStrictEqual(lines, ['app', 'procs|ChatGPT.exe', 'procs|ChatGPT.exe', 'procs|ChatGPT.exe']);
  } finally {
    p.dispose();
    delete process.env.SWITCHER_PS; delete process.env.SWITCHER_PS_ARGS;
  }
});

test('Windows 常驻查询：超时换新进程后，旧进程的输出和退出不影响新请求', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fakeps-'));
  const script = path.join(dir, 'fakeps.js');
  const flag = path.join(dir, 'first');
  // 第一个进程：查 app 正常，查进程时不回答，被杀后过一会儿才吐出一个过时的回答；之后的进程都正常
  fs.writeFileSync(script, `
    const fs = require('fs');
    const first = !fs.existsSync(${JSON.stringify(flag)}); fs.writeFileSync(${JSON.stringify(flag)}, '1');
    process.on('SIGTERM', () => { process.stdout.write('2|[]\\n'); setTimeout(() => process.exit(0), 30); });
    require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const k = line.indexOf('|'); const id = line.slice(0, k); const l = line.slice(k + 1);
      if (l === 'app') return process.stdout.write(id + '|' + JSON.stringify({ name: 'OpenAI.Codex', family: 'F', location: 'C:\\\\WA\\\\OpenAI.Codex_1_x64__p', exe: 'C:\\\\WA\\\\OpenAI.Codex_1_x64__p\\\\ChatGPT.exe', appIds: ['App'] }) + '\\n');
      if (first) return; // 卡住
      setTimeout(() => process.stdout.write(id + '|' + JSON.stringify([{ pid: 9, ppid: 1, name: 'ChatGPT.exe', exe: 'C:\\\\WA\\\\OpenAI.Codex_1_x64__p\\\\ChatGPT.exe', cmd: 'x', start: 5 }]) + '\\n'), 80);
    });`);
  process.env.SWITCHER_PS = process.execPath;
  process.env.SWITCHER_PS_ARGS = JSON.stringify([script]);
  process.env.SWITCHER_PS_TIMEOUT_MS = '300';
  const p = win32.createPlatform({ appDir: dir });
  try {
    await p.ready();
    await assert.rejects(p.fresh(), /超时/);
    // 新进程的请求在旧进程退出（并吐出过时回答）的时候还在等：不能被它弄失败或弄错
    const r = await p.fresh();
    assert.deepStrictEqual(r.chatgpt.map((x) => x.pid), [9]);
    const r2 = await p.fresh();
    assert.deepStrictEqual(r2.chatgpt.map((x) => x.pid), [9]);
  } finally {
    p.dispose();
    delete process.env.SWITCHER_PS; delete process.env.SWITCHER_PS_ARGS; delete process.env.SWITCHER_PS_TIMEOUT_MS;
  }
});

test('Windows：查不到安装信息时 ready() 报错，不让切换', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fakeps-'));
  const script = path.join(dir, 'fakeps.js');
  fs.writeFileSync(script, 'process.exit(3)');
  process.env.SWITCHER_PS = process.execPath;
  process.env.SWITCHER_PS_ARGS = JSON.stringify([script]);
  const p = win32.createPlatform({ appDir: dir });
  try {
    await assert.rejects(p.ready(), /还没查到 ChatGPT 的安装信息/);
  } finally {
    p.dispose();
    delete process.env.SWITCHER_PS; delete process.env.SWITCHER_PS_ARGS;
  }
});

test('.desktop 的 Exec 引号转义', () => {
  assert.strictEqual(desktopQuote('/a b/c'), '"/a b/c"');
  assert.strictEqual(desktopQuote('/a$b'), '"/a\\\\$b"');
  assert.strictEqual(desktopQuote('/a"b'), '"/a\\\\"b"');
  assert.strictEqual(desktopQuote('/a\\b'), '"/a\\\\\\\\b"');
  assert.strictEqual(desktopQuote('/a%20b'), '"/a%%20b"');
});

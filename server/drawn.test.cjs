// SPDX-License-Identifier: GPL-3.0-or-later
// What is on the screen, not only in the data: starts the real app headless, so it needs app/ziro/setup,
// free ports 8270-8272 and about a minute. Run alone: scripts/pcb-heavy node --test app/ziro/drawn.test.cjs
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const INSPECT = 9339;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(what, check, seconds = 90) {
  for (let i = 0; i < seconds * 2; i++) {
    const got = await check().catch(() => undefined);
    if (got) return got;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** How many pixels differ between two captures (base64 bitmaps, 4 bytes a pixel). */
function differing(a, b) {
  const [x, y] = [a, b].map((v) => Buffer.from(v, 'base64'));
  let count = 0;
  for (let i = 0; i < x.length; i += 4) if (x.readUInt32LE(i) !== y.readUInt32LE(i)) count++;
  return count;
}

/** Runs JavaScript in Electron's main process through its inspector. */
async function mainProcess() {
  const url = await until('the app', async () => (await (await fetch(`http://127.0.0.1:${INSPECT}/json/list`)).json())[0].webSocketDebuggerUrl);
  const ws = new WebSocket(url);
  await new Promise((done) => ws.addEventListener('open', done));
  let id = 0;
  const run = (expression) => new Promise((done, fail) => {
    const n = ++id;
    const on = (message) => {
      const data = JSON.parse(message.data);
      if (data.id !== n) return;
      ws.removeEventListener('message', on);
      const thrown = data.result?.exceptionDetails;
      if (thrown) fail(new Error(thrown.exception?.description ?? thrown.text));
      else done(data.result?.result?.value);
    };
    ws.addEventListener('message', on);
    ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
  });
  return { run, close: () => ws.close() };
}

test('a selected block stays on screen through a pin from the code, Undo and Redo', { timeout: 240000 }, async (t) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rocket-drawn-'));
  const app = spawn(path.join(__dirname, 'run'), [], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, ROCKETEDA_ELECTRON_ARGS: `--inspect=${INSPECT} --ozone-platform=headless --user-data-dir=${profile}` },
  });
  const ended = new Promise((done) => app.on('exit', done));
  let main;
  t.after(async () => {
    // the app's own quit, so that run stops its servers; the group is ours alone
    await main?.run("process.mainModule.require('electron').app.exit(0)").catch(() => {});
    main?.close();
    const late = setTimeout(() => process.kill(-app.pid, 'SIGTERM'), 10000);
    await ended;
    clearTimeout(late);
    fs.rmSync(profile, { recursive: true, force: true });
  });
  main = await mainProcess();
  const window = "process.mainModule.require('electron').BrowserWindow.getAllWindows()[0]";
  const page = (code) => main.run(`${window}.webContents.executeJavaScript(${JSON.stringify(code)}, true)`);
  await until('the page', () => main.run(`${window}.webContents.getURL().includes('8270')`));
  // The headless screen is small, and ZIRO shows a "bigger screen" page on it: emulate a laptop's.
  await main.run(`(async () => { const page = ${window}.webContents; page.debugger.attach(); await page.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, screenWidth: 1920, screenHeight: 1080, deviceScaleFactor: 1, mobile: false }); page.reload(); return true; })()`);
  await sleep(12000);
  await until('the schematic', () => page(`(() => {
    if (globalThis.__rocketedaSch?.readLive?.((f) => [...f.GetScreen().Items()].some((i) => i.GetName?.() === 'digital'))) return true;
    [...document.querySelectorAll('*')].find((e) => !e.children.length && e.textContent === 'Edit the project schematic')?.click();
    return false;
  })()`));
  await sleep(5000);

  const tool = (name, call) => page(`globalThis.__rocketedaSch.readLive((frame) => { const tool = frame.GetToolManager().FindTool('${name}'); ${call}; return true; })`);
  const onSheet = "[...frame.GetScreen().Items()].find((i) => i.GetName?.() === 'digital')";
  const state = () => page(`globalThis.__rocketedaSch.readLive((frame) => { const sheet = ${onSheet}; return { pins: sheet.GetPins().map((p) => p.GetText()), hidden: (sheet.m_viewPrivData.m_flags & 2) !== 0 }; })`);
  const drawn = async () => {
    await sleep(3000);
    return main.run(`(async () => { const w = ${window}; const box = await w.webContents.executeJavaScript("(() => { const r = [...document.querySelectorAll('canvas')].map((c) => c.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0]; return { x: Math.ceil(r.x), y: Math.ceil(r.y), width: Math.floor(r.width) - 1, height: Math.floor(r.height) - 1 }; })()"); return (await w.webContents.capturePage(box)).toBitmap().toString('base64'); })()`);
  };

  await tool('common.InteractiveSelection', `tool.AddItemToSel(${onSheet})`);
  assert.equal((await state()).hidden, true, 'a selected block is painted as the selection');
  await page(`import('/@fs${__dirname}/src/code/livepins.ts').then((m) => m.applyPorts('digital', [], [{ name: 'demo_in', direction: 'input', width: 1 }]))`);
  const added = await drawn();
  // Real input, as a person gives it: a click on the empty sheet, then the keys.
  const input = (method, params) => main.run(`${window}.webContents.debugger.sendCommand('${method}', ${JSON.stringify(params)}).then(() => true)`);
  for (const type of ['mousePressed', 'mouseReleased']) await input('Input.dispatchMouseEvent', { type, x: 380, y: 800, button: 'left', clickCount: 1 });
  const press = async (key) => {
    const event = { modifiers: 2, key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
    for (const type of ['keyDown', 'keyUp']) await input('Input.dispatchKeyEvent', { type, ...event });
  };
  await sleep(1500);
  await press('z');
  const undone = await drawn();
  await press('y');
  const redone = await drawn();

  const after = await state();
  assert.ok(after.pins.includes('demo_in'), 'Redo brings the pin back');
  assert.ok(differing(added, undone) > 0, 'the picture follows Undo');
  // Not exactly zero: the bus beside the block is redrawn a little differently (some 150 pixels).
  // A block that vanishes changes tens of thousands.
  assert.ok(differing(added, redone) < 1000, `after Redo ${differing(added, redone)} pixels differ from when the pin was added`);
  assert.equal(after.hidden, false, 'the block is not left hidden');
});

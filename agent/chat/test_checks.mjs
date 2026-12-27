// SPDX-License-Identifier: MIT
// node --test agent/chat/test_checks.mjs
// A scripted assistant draws on the chip; the app itself must then run DRC, LVS and simulation and say
// only what ran. The assistant, the layout server, the simulation server and the check engine are all
// stand-ins: this tests the chat server's part, not the tools' verdicts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rocket-checks-test-'));
const project = path.join(root, 'project');
const state = {};
const script = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!${process.execPath}\n${text}`, { mode: 0o755 });
};

// the assistant: draws one box through the chip tools (when told to), then ends its turn
script(path.join(root, 'bin/claude'), `
if (process.argv.includes('--version')) process.exit(0);
const config = JSON.parse(process.argv[process.argv.indexOf('--mcp-config') + 1]);
let asked = '';
process.stdin.on('data', (c) => (asked += c)).on('end', async () => {
  if (asked.includes('draw'))
    await fetch(config.mcpServers.chip.url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'add_box', arguments: {} } }) });
  console.log(JSON.stringify({ type: 'result', usage: {} }));
});
`);
// the check engine: answers with what the test asks for
script(path.join(root, 'engine/.venv/bin/python'), `
let asked = '';
process.stdin.on('data', (c) => (asked += c)).on('end', () => {
  const { op } = JSON.parse(asked);
  console.log(JSON.stringify(op === 'drc' && process.env.FAKE_DRC === 'FAIL'
    ? { verdict: 'FAIL', findings: [{ message: 'min. m1 width' }] } : { verdict: 'PASS' }));
});
`);

const listen = (handler) =>
  new Promise((done) => {
    const server = http.createServer(handler).listen(0, '127.0.0.1', () => done(server));
  });
const answer = (res, value) => res.end(JSON.stringify(value));
let layout;
let sims;
let app;
let port;

before(async () => {
  layout = await listen((req, res) => {
    if (req.url === '/api/info') return answer(res, { project: 'chip' });
    if (req.url === '/api/revision') return answer(res, { revision: String(state.revision) });
    if (req.url === '/api/snapshot') {
      state.folder = fs.mkdtempSync(path.join(root, 'shot-'));
      fs.writeFileSync(path.join(state.folder, 'top.gds'), '');
      return answer(res, { file: path.join(state.folder, 'top.gds'), folder: state.folder, root: project, stem: 'top', revision: String(state.revision) });
    }
    if (req.url === '/mcp') {
      state.revision++; // the box is drawn
      return answer(res, { jsonrpc: '2.0', id: 1, result: { content: [] } });
    }
    res.writeHead(404).end();
  });
  sims = await listen((req, res) => {
    if (state.editDuringCheck) state.revision++;
    answer(res, state.sim);
  });
  Object.assign(process.env, {
    HOME: root,
    PATH: `${path.join(root, 'bin')}:${process.env.PATH}`,
    ROCKET_ENGINE: path.join(root, 'engine'),
    ROCKET_VIEW_PORT: String(layout.address().port),
    ROCKET_SIMS_PORT: String(sims.address().port),
  });
  const { chatVitePlugin } = await import('./server.mjs');
  let agent;
  app = await listen((req, res) => {
    req.url = req.url.slice('/agent'.length);
    agent(req, res);
  });
  port = app.address().port;
  chatVitePlugin({ port, hosts: [`127.0.0.1:${port}`] }).configureServer({ middlewares: { use: (_, handler) => (agent = handler) } });
});
beforeEach(() => {
  Object.assign(state, { revision: 1, sim: { runs: [{ status: 'pass' }] }, editDuringCheck: false, folder: null });
  delete process.env.FAKE_DRC;
  fs.mkdirSync(path.join(project, 'netlist'), { recursive: true });
  fs.writeFileSync(path.join(project, 'netlist/top.pnl.v'), '');
});
after(() => {
  for (const server of [app, layout, sims]) server.close().closeAllConnections();
  fs.rmSync(root, { recursive: true, force: true });
});

/** One turn as the page sees it; the page says the chip project is on screen. */
async function turn(message) {
  const post = (url, value) =>
    fetch(`http://127.0.0.1:${port}/agent/${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify(value),
    });
  const events = [];
  let held = '';
  const reply = await post('chat', { message, project: 'chip', tools: [] });
  for await (const chunk of reply.body) {
    held += Buffer.from(chunk).toString();
    const lines = held.split('\n');
    held = lines.pop();
    for (const event of lines.map((l) => JSON.parse(l))) {
      events.push(event);
      if (event.type === 'whereami') await post('tool-result', { id: event.id, text: 'chip' });
    }
  }
  return events;
}
const done = (events) => Object.fromEntries(events.filter((e) => e.type === 'check' && e.state === 'done').map((e) => [e.check, e]));

test('after the assistant draws, all three checks run without it asking, before the turn ends', async () => {
  const events = await turn('draw');
  assert.deepEqual(events.filter((e) => e.type === 'error'), []);
  assert.deepEqual(events.filter((e) => e.type === 'check' && e.state === 'running').map((e) => e.check).sort(), ['drc', 'lvs', 'sim']);
  for (const check of ['drc', 'lvs', 'sim']) assert.equal(done(events)[check]?.verdict, 'PASS', check);
  assert.equal(done(events).drc.outdated, false);
  assert.equal(events.at(-1).type, 'done');
  assert.equal(fs.existsSync(state.folder), false, 'the snapshot of the unsaved drawing is removed');
});

test('a turn that draws nothing runs no checks', async () => {
  assert.deepEqual((await turn('what is this?')).filter((e) => e.type === 'check'), []);
});

test('a failure is shown as a failure, and a check that did not run is never PASS', async () => {
  process.env.FAKE_DRC = 'FAIL';
  fs.rmSync(path.join(project, 'netlist/top.pnl.v'));
  state.sim = { error: 'ngspice is not installed' };
  const got = done(await turn('draw'));
  assert.equal(got.drc.verdict, 'FAIL');
  assert.match(got.drc.detail, /min\. m1 width/);
  for (const check of ['lvs', 'sim']) assert.equal(got[check].verdict, 'did not run', check);
});

test('a drawing that changed while it was checked is marked as outdated', async () => {
  state.editDuringCheck = true;
  assert.equal(done(await turn('draw')).drc.outdated, true);
});

// SPDX-License-Identifier: MIT
// node --test app/ziro/src/code/test.mjs  (needs yosys and python3 on PATH)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { codeMiddleware } from './server.mjs';
import { designView, netlist, place } from './design.mjs';
import { cone } from './cone.ts';
import { opens } from './opens.ts';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-code-test-'));
const token = 'test-token-0123456789';
let base;
let server;

before(async () => {
  fs.cpSync(path.join(app, 'examples/chip'), folder, { recursive: true });
  fs.cpSync(path.join(app, 'examples/chip/source'), path.join(folder, 'source'), { recursive: true });
  fs.copyFileSync(path.join(app, 'code_editor/code-map.json'), path.join(folder, 'source/code-map.json'));
  server = http.createServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const host = `127.0.0.1:${server.address().port}`;
  base = `http://${host}`;
  const code = codeMiddleware({ projectDir: folder, token, hosts: [host] });
  server.on('request', (req, res) => code(req, res, () => res.writeHead(404).end()));
});

after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(folder, { recursive: true, force: true });
});

async function call(route, body, headers = { 'x-code-token': token }) {
  const response = await fetch(base + route, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}

test('refuses a request without the token, with another origin, or for a file outside the project', async () => {
  assert.equal((await call('/code/project', undefined, {})).status, 403);
  assert.equal((await call('/code/terminal', {}, { 'x-code-token': 'wrong-token-0123456789' })).status, 403);
  assert.equal((await call('/code/project', undefined, { 'x-code-token': token, origin: 'http://evil.example' })).status, 403);
  assert.equal((await call('/code/file?path=../../etc/x.py')).status, 400);
});

test('a generated netlist is not listed as source and is not where a module is found', async () => {
  assert.ok(fs.existsSync(path.join(folder, 'netlist/waveform_gen.pnl.v')));
  const { data } = await call('/code/project');
  assert.doesNotMatch(JSON.stringify(data), /netlist\/|\.pnl\.v/);
});

test('maps the demo chip blocks to their sources', async () => {
  const { data } = await call('/code/project');
  const source = Object.fromEntries(data.blocks.map((b) => [b.name, b.source]));
  assert.equal(source.digital, 'source/waveform_gen.v');
  assert.equal(source['R-2R DAC (sky130)'], 'source/pdk_dac_sweep.py');
  assert.equal(source['RC filter (sky130)'], null);
});

test('a double-click goes down every sheet of the demo chip; only digital has the Design view', async () => {
  const { data } = await call('/code/project');
  const named = new Set(data.blocks.filter((b) => b.source).map((b) => b.name));
  const designs = new Map(data.blocks.flatMap((b) => (b.module ? [[b.name, b.module]] : [])));
  const sheets = fs
    .readdirSync(folder)
    .filter((f) => f.endsWith('.kicad_sch'))
    .flatMap((f) => [...fs.readFileSync(path.join(folder, f), 'utf8').matchAll(/"Sheetname" "([^"]+)"/g)].map((m) => m[1]));
  const bits = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => `bit slice (bit${n})`);
  assert.deepEqual(sheets.toSorted(), ['R-2R DAC (sky130)', 'RC filter (sky130)', 'digital', ...bits].toSorted());
  for (const name of sheets) assert.equal(opens(name, true, designs, named), name === 'digital' ? 'design' : 'ziro', name);
  // a single part with a source still opens it
  const part = data.blocks.find((b) => b.level === 1 && b.sheet === 'digital.kicad_sch' && b.source);
  assert.equal(opens(part.name, false, designs, named), 'source');
});

test('lists the named blocks inside digital and finds each at its line', async () => {
  const { data } = await call('/code/project');
  assert.equal(data.blocks.filter((b) => b.level === 1 && b.sheet === 'digital.kicad_sch').length, 6);
  const sine = await call(`/code/locate?name=${encodeURIComponent('sine table (sine_rom.v)')}`);
  assert.deepEqual(sine.data.at, { path: 'source/sine_rom.v', line: 3 });
  const adder = await call(`/code/locate?name=${encodeURIComponent('Adder, 8-bit')}`);
  assert.equal(adder.data.at.path, 'source/waveform_gen.v');
  assert.ok(adder.data.at.line > 30);
  assert.equal((await call('/code/locate?name=nothing')).data.at, null);
});

test('reports ports of unsaved text, or the Yosys error and its line', async () => {
  const file = 'source/waveform_gen.v';
  const { data } = await call(`/code/file?path=${file}`);
  const added = data.text.replace('input  wire             en,', 'input  wire             en,\n    input  wire             hold,');
  const good = await call('/code/ports', { path: file, text: added });
  assert.ok(good.data.modules.waveform_gen.some((p) => p.name === 'hold' && p.direction === 'input' && p.width === 1));
  const bad = await call('/code/ports', { path: file, text: data.text.replace('input  wire             en,', 'input  wire en') });
  assert.equal(bad.data.ok, false);
  assert.match(bad.data.message, /syntax error/);
  assert.ok(bad.data.line > 1);
});

test('never saves over a change made by another program', async () => {
  const stale = await call('/code/file', { path: 'source/sine_rom.v', text: 'x', base: 'not what is on disk' });
  assert.equal(stale.status, 409);
});

test('the terminal is a Python session with the project loaded', async () => {
  const stream = await fetch(`${base}/code/terminal`, { method: 'POST', headers: { 'x-code-token': token }, body: '{"cols":80,"rows":20}' });
  const id = stream.headers.get('x-terminal-id');
  const reader = stream.body.getReader();
  let out = '';
  const until = async (text) => {
    while (!out.includes(text)) {
      const { done, value } = await reader.read();
      assert.ok(!done, `ended before ${text}: ${out}`);
      out += Buffer.from(value);
    }
  };
  await until('>>>');
  await call('/code/terminal/input', { id, data: 'print(len(sources), schematic.name)\r' });
  await until('3 waveform_generator.kicad_sch');
  await reader.cancel();
});

test('the Design view holds exactly the blocks and wires of the Yosys netlist', async () => {
  const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), '../examples/chip/source');
  const sources = Object.fromEntries(['waveform_gen.v', 'sine_rom.v'].map((f) => [f, fs.readFileSync(path.join(folder, f), 'utf8')]));
  const read = await netlist(sources, 'waveform_gen');
  assert.ok(read.ok, read.message);
  const cells = read.json.modules.waveform_gen.cells;
  const view = await place(designView(read.json, 'waveform_gen'));
  assert.deepEqual(view.blocks.map((b) => b.id).sort(), Object.keys(cells).sort());
  assert.equal(view.blocks.length, 12);
  assert.equal(new Set(view.blocks.map((b) => b.label)).size, 12);
  for (const label of ['phase_reg', 'dout_reg', 'u_sine_rom']) assert.ok(view.blocks.some((b) => b.label === label), label);
  // Every cell input bit that something drives is on exactly one wire.
  const module = read.json.modules.waveform_gen;
  const driven = new Set(Object.values(module.ports).filter((p) => p.direction === 'input').flatMap((p) => p.bits));
  for (const c of Object.values(cells))
    for (const [pin, bits] of Object.entries(c.connections)) if (c.port_directions[pin] === 'output') bits.forEach((b) => driven.add(b));
  let expected = 0;
  for (const c of Object.values(cells))
    for (const [pin, bits] of Object.entries(c.connections)) if (c.port_directions[pin] !== 'output') expected += bits.filter((b) => driven.has(b) && typeof b === 'number').length;
  for (const p of Object.values(module.ports)) if (p.direction === 'output') expected += p.bits.filter((b) => driven.has(b) && typeof b === 'number').length;
  assert.equal(view.wires.reduce((n, w) => n + w.width, 0), expected);
  for (const w of view.wires) assert.ok(w.points.length >= 2);
  console.log(view.blocks.map((b) => `${b.label}|${b.lines[0]?.start ?? '-'}`).join('; '), `${view.width}x${view.height}`);
});

test('an added operator appears, and broken Verilog reports its line', async () => {
  const text = 'module m(input [3:0] a, b, output [3:0] y);\n  assign y = a + b;\nendmodule\n';
  const one = await netlist({ 'm.v': text }, 'm');
  const two = await netlist({ 'm.v': text.replace('a + b', '(a + b) ^ a') }, 'm');
  assert.equal(designView(one.json, 'm').blocks.length, 1);
  assert.equal(designView(two.json, 'm').blocks.length, 2);
  const bad = await netlist({ 'm.v': text.replace('a + b', 'a +') }, 'm');
  assert.deepEqual([bad.ok, bad.file, bad.line], [false, 'm.v', 2]);
});

test('what feeds and what it drives stop at registers', async () => {
  const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), '../examples/chip/source');
  const sources = Object.fromEntries(['waveform_gen.v', 'sine_rom.v'].map((f) => [f, fs.readFileSync(path.join(folder, f), 'utf8')]));
  const view = designView((await netlist(sources, 'waveform_gen')).json, 'waveform_gen');
  const id = (label) => view.blocks.find((b) => b.label === label).id;
  const names = (nodes) => [...nodes].map((n) => view.blocks.find((b) => b.id === n)?.label ?? n).sort();
  // phase_reg is fed by the adder, which is fed by phase_reg again: a register is where the walk ends.
  assert.deepEqual(names(cone(view, id('phase_reg'), 'feeds').nodes).filter((n) => !n.startsWith('port:')), ['add (line 53)', 'phase_reg']);
  const fed = names(cone(view, id('dout_reg'), 'feeds').nodes);
  for (const n of ['mux (line 56)', 'mux tri_val', 'u_sine_rom', 'phase_reg', 'port:mode']) assert.ok(fed.includes(n), n);
  assert.ok(!fed.includes('add (line 53)'), 'walked through phase_reg');
  assert.ok(!fed.includes('port:step'), 'walked through phase_reg');
  const driven = names(cone(view, id('add (line 53)'), 'drives').nodes);
  assert.deepEqual(driven, ['add (line 53)', 'phase_reg']);
});

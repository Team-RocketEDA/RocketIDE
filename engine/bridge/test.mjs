// The engine's verdicts through our endpoint. Needs ROCKET_ENGINE (a rocket-engine folder) and klayout.
//   node --test app/ziro/src/engine/test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { engineVitePlugin } from './server.mjs';

const engine = process.env.ROCKET_ENGINE || path.resolve(import.meta.dirname, '..');
const skip = !fs.existsSync(path.join(engine, '.venv/bin/python')) && 'run engine/setup first';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-test-'));
const hosts = [];
let server;
let plugin;
let url;

before(async () => {
  if (skip) return;
  execFileSync('klayout', ['-b', '-r', path.join(engine, 'tests/adapters/fixtures/drc_sky130/make_cells.py')], { cwd: work, stdio: 'ignore' });
  let handle;
  plugin = engineVitePlugin({ hosts, projectDir: work });
  plugin.configureServer({ middlewares: { use: (f) => (handle = f) }, httpServer: null });
  server = http.createServer((req, res) => handle(req, res, () => res.writeHead(404).end()));
  await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${server.address().port}`;
  hosts.push(`127.0.0.1:${server.address().port}`);
});
after(() => {
  plugin?.close();
  server?.close();
  server?.closeAllConnections();
  fs.rmSync(work, { recursive: true, force: true });
});

const run = async (body, headers = { 'Content-Type': 'application/json' }) => {
  const answer = await fetch(`${url}/engine/run`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: answer.status, ...(await answer.json()) };
};

test('a known good cell passes and a known bad one fails, with boxes in nm', { skip }, async () => {
  const good = await run({ op: 'drc', target: 'good.gds' });
  assert.equal(good.verdict, 'PASS', good.log);
  assert.deepEqual(good.findings, []);
  const bad = await run({ op: 'drc', target: path.join(work, 'bad.gds') });
  assert.equal(bad.verdict, 'FAIL', bad.log);
  assert.ok(bad.findings.length >= 1, bad.log);
  assert.equal(bad.findings[0].rule, 'm1.1');
  const [x0, y0, x1, y1] = bad.findings[0].boxes[0];
  assert.ok(x0 >= 0 && x1 <= 50 && y0 >= 0 && y1 <= 2000 && x1 > x0 - 1 && y1 > y0, JSON.stringify(bad.findings[0]));
});

test('what cannot run is an ERROR, never a PASS', { skip }, async () => {
  fs.writeFileSync(path.join(work, 'broken.gds'), 'not a layout');
  for (const body of [{ op: 'drc', target: 'missing.gds' }, { op: 'drc', target: 'broken.gds' }, { op: 'nonsense', target: 'good.gds' }]) {
    const answer = await run(body);
    assert.equal(answer.verdict, 'ERROR', `${JSON.stringify(body)} ${answer.log}`);
    assert.ok(answer.log);
  }
});

test('only this page may run the engine, on files of this project', { skip }, async () => {
  assert.equal((await run({ op: 'drc', target: 'good.gds' }, { 'Content-Type': 'text/plain' })).status, 403);
  assert.equal((await run({ op: 'drc', target: 'good.gds' }, { 'Content-Type': 'application/json', Origin: 'http://evil.example' })).status, 403);
  assert.equal((await run({ op: 'drc', target: '/etc/hostname' })).verdict, 'ERROR');
});

const fixture = (name) => fs.copyFileSync(path.join(engine, 'tests/adapters/fixtures/hdl', name), path.join(work, name));

test('lint passes good Verilog and fails broken Verilog, with the file and line', { skip }, async () => {
  fixture('counter.v');
  const good = await run({ op: 'lint', target: 'counter.v' });
  assert.equal(good.verdict, 'PASS', good.log);
  fs.writeFileSync(path.join(work, 'broken.v'), 'module broken(input a, output y);\n  assign y = a &;\nendmodule\n');
  const bad = await run({ op: 'lint', target: 'broken.v' });
  assert.equal(bad.verdict, 'FAIL', bad.log);
  assert.equal(path.basename(bad.findings[0].file), 'broken.v', JSON.stringify(bad.findings));
  assert.equal(bad.findings[0].line, 2);
});

test('the testbench passes on the good bench and fails on the bad one', { skip }, async () => {
  for (const name of ['counter.v', 'counter_broken.v', 'tb_pass.v']) fixture(name);
  const good = await run({ op: 'hdl_test', target: 'counter.v', options: { sources: ['counter.v', 'tb_pass.v'] } });
  assert.equal(good.verdict, 'PASS', good.log);
  const bad = await run({ op: 'hdl_test', target: 'counter.v', options: { sources: ['counter_broken.v', 'tb_pass.v'] } });
  assert.equal(bad.verdict, 'FAIL', bad.log);
  assert.ok(bad.findings.length >= 1, bad.log);
});

const inverter = (load) =>
  `.subckt inv a y vdd vss\nX0 y a vdd vdd sky130_fd_pr__pfet_01v8 w=1 l=0.15\nX1 y a ${load} vss sky130_fd_pr__nfet_01v8 w=0.65 l=0.15\n.ends\n`;

test('LVS passes matching netlists and fails a wrong connection', { skip }, async () => {
  fs.writeFileSync(path.join(work, 'schematic.spice'), inverter('vss'));
  fs.writeFileSync(path.join(work, 'layout.spice'), inverter('vss'));
  fs.writeFileSync(path.join(work, 'wrong.spice'), inverter('vdd'));
  const options = { schematic: 'schematic.spice', cell: 'inv' };
  const good = await run({ op: 'lvs', target: 'layout.spice', options });
  assert.equal(good.verdict, 'PASS', good.log);
  const bad = await run({ op: 'lvs', target: 'wrong.spice', options });
  assert.equal(bad.verdict, 'FAIL', bad.log);
  assert.ok(bad.findings.length >= 1, bad.log);
});

const demoSource = path.resolve(import.meta.dirname, '../../examples/chip/source');
test("one file named: the demo chip's sources and its bench are found, and both checks pass",
  { skip: skip || (!fs.existsSync(demoSource) && 'demo chip sources unavailable') }, async () => {
  const source = demoSource;
  fs.cpSync(source, path.join(work, 'source'), { recursive: true });
  for (const op of ['lint', 'hdl_test']) {
    const answer = await run({ op, target: 'source/waveform_gen.v' });
    assert.equal(answer.verdict, 'PASS', `${op} ${answer.log}`);
  }
  fs.rmSync(path.join(work, 'source/bench'), { recursive: true });
  const none = await run({ op: 'hdl_test', target: 'source/waveform_gen.v' });
  assert.equal(none.verdict, 'ERROR', none.log);
  assert.match(none.log, /no testbench/);
});

test('LVS extracts a sky130 cell and distinguishes a match from a broken reference', { skip }, async (t) => {
  const cell = 'sky130_fd_sc_hd__inv_2';
  execFileSync(path.join(engine, '.venv/bin/python'), ['-c', `
import os, shutil
from pathlib import Path
from rocket_engine.adapters.lvs_netgen import slice_subckt
from rocket_engine.interfaces.pdks import list_pdks, resolve_deck

os.environ.setdefault('ROCKETEDA_HOME', str(Path(os.environ['ROCKET_ENGINE']) / '.stores/rocketeda'))
pdk = next(p for p in list_pdks() if 'sky130' in p['id'].lower())
lib = 'libs.ref/sky130_fd_sc_hd'
def asset(name):
    return resolve_deck(pdk['id'], pdk['revision'], f'{lib}/{name}')['path']

shutil.copyfile(asset('mag/${cell}.mag'), '${cell}.mag')
good = slice_subckt(Path(asset('spice/sky130_fd_sc_hd.spice')).read_text(), '${cell}')
assert good.count('X3 Y A VPWR VPB ') == 1
Path('match.spice').write_text(good)
Path('bare.spice').write_text(''.join(l for l in good.splitlines(True) if not l.startswith(('.subckt', '.ends'))))
Path('mismatch.spice').write_text(good.replace('X3 Y A VPWR VPB ', 'X3 Y A VPWR VPB_BAD '))
`], { cwd: work, env: { ...process.env, ROCKET_ENGINE: engine, PYTHONDONTWRITEBYTECODE: '1' } });

  // pins cannot be compared against a netlist without them: never a PASS
  assert.notEqual((await run({ op: 'lvs', target: `${cell}.mag`, options: { cell, schematic: 'bare.spice' } })).verdict, 'PASS');
  for (const [schematic, expected] of [['match.spice', 'PASS'], ['mismatch.spice', 'FAIL']]) {
    const start = performance.now();
    const result = await run({ op: 'lvs', target: `${cell}.mag`, options: { cell, schematic } });
    assert.equal(result.verdict, expected, result.log);
    assert.equal(result.findings.length > 0, expected === 'FAIL', result.log);
    t.diagnostic(`${schematic} → ${result.verdict} in ${Math.round(performance.now() - start)} ms`);
  }
});

const analog = process.env.ROCKET_DAC_ANALOG;
test('LVS compares the waveform-generator macro against the supplied DAC netlists',
  { skip: skip || (!analog && 'set ROCKET_DAC_ANALOG to test the DAC fixture') }, async (t) => {
  const cell = 'r2r_dac8_macro';
  const target = `${cell}.gds`;
  fs.copyFileSync(path.join(analog, 'gds', target), path.join(work, target));
  fs.copyFileSync(path.join(analog, 'r2r_dac8.spice'), path.join(work, 'r2r_dac8.spice'));
  const pdk = fs.readFileSync(path.join(analog, 'xschem/r2r_dac8_pdk.spice'), 'utf8');
  const broken = pdk.replace(/^XR76 n6 vout /m, 'XR76 vgnd vout ');
  assert.notEqual(broken, pdk);
  fs.writeFileSync(path.join(work, 'r2r_dac8_pdk.spice'), pdk);
  fs.writeFileSync(path.join(work, 'r2r_dac8_broken.spice'), broken);

  for (const schematic of ['r2r_dac8.spice', 'r2r_dac8_pdk.spice', 'r2r_dac8_broken.spice']) {
    const start = performance.now();
    const result = await run({ op: 'lvs', target, options: { cell, schematic } });
    // The supplied macro is a partial passive layout and differs from both references.
    assert.equal(result.verdict, 'FAIL', result.log);
    assert.ok(result.findings.length, result.log);
    t.diagnostic(`${schematic} → ${result.verdict} in ${Math.round(performance.now() - start)} ms · ${result.findings[0].message}`);
  }
});

const poweredGds = process.env.ROCKET_WAVEFORM_GDS;
const poweredReference = process.env.ROCKET_WAVEFORM_PNL;
test('digital GDS matches powered Verilog, finds a pin swap, and reuses only the same GDS', {
  skip: skip || (!(poweredGds && poweredReference) && 'set ROCKET_WAVEFORM_GDS and ROCKET_WAVEFORM_PNL'),
}, async (t) => {
  const target = 'waveform_gen.gds';
  const original = fs.readFileSync(poweredGds);
  fs.writeFileSync(path.join(work, target), original);
  const source = fs.readFileSync(poweredReference, 'utf8');
  const connection = /(_574_\s*\(\.CLK\(clknet_1_1__leaf_clk\),\s*)\.D\(_000_\),(\s*)\.RESET_B\(net71\)/g;
  assert.equal([...source.matchAll(connection)].length, 1);
  fs.writeFileSync(path.join(work, 'reference.pnl.v'), source);
  fs.writeFileSync(path.join(work, 'swapped.pnl.v'), source.replace(connection, '$1.D(net71),$2.RESET_B(_000_)'));
  fs.writeFileSync(path.join(work, 'unreadable.pnl.v'), Buffer.from([0xff, 0xfe, 0xff]));

  async function compare(schematic, verdict) {
    const started = performance.now();
    const result = await run({ op: 'lvs', target, options: { cell: 'waveform_gen', schematic } });
    assert.equal(result.verdict, verdict, result.log);
    t.diagnostic(`${schematic} → ${result.verdict} in ${Math.round(performance.now() - started)} ms`);
    return result;
  }

  const match = await compare('reference.pnl.v', 'PASS');
  assert.deepEqual(match.findings, []);
  const mismatch = await compare('swapped.pnl.v', 'FAIL');
  for (const net of ['_000_', 'net71']) {
    assert.ok(mismatch.findings.some((finding) => finding.message === `Net: ${net}`),
      JSON.stringify(mismatch.findings));
  }
  await compare('unreadable.pnl.v', 'ERROR');
  assert.equal(JSON.parse(match.log).extraction_cache_hit, false);
  assert.equal(JSON.parse(mismatch.log).extraction_cache_hit, true);

  // Change the BGNLIB modification timestamp in place without changing any geometry or connectivity.
  assert.equal(original.readUInt32BE(6), 0x001c0102);
  const changed = Buffer.from(original);
  changed.writeUInt16BE((original.readUInt16BE(20) + 1) % 60, 20);
  fs.writeFileSync(path.join(work, target), changed);
  const rechecked = await compare('reference.pnl.v', 'PASS');
  assert.equal(JSON.parse(rechecked.log).extraction_cache_hit, false);
});

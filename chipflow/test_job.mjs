// node --test chipflow/test_job.mjs
// A new chip job holds nothing of the example's: no PASS before it is built, no waves, a blank sheet.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createChecks } from '../agent/chat/checks.mjs';
import { drawDigital } from '../eeschema/yosys/server.mjs';

const app = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rocket-job-test-'));
const newJob = (name) => {
  const job = path.join(tmp, name);
  execFileSync('sh', [path.join(app, 'chipflow/new-job.sh'), job]);
  return job;
};
const listen = (handler) =>
  new Promise((done) => {
    const server = http.createServer(handler).listen(0, '127.0.0.1', () => done(server));
  });

test('no automatic check says PASS about the example', async (t) => {
  const job = newJob('unbuilt');
  // a simulation server that would pass: it must not even be asked for a job
  const sims = await listen((req, res) => res.end(JSON.stringify({ runs: [{ title: 'example', status: 'pass' }] })));
  const layout = await listen((req, res) =>
    res.end(JSON.stringify(req.url === '/api/snapshot' ? { error: 'there is no layout yet' } : { revision: null, root: job })));
  t.after(() => (sims.close(), layout.close()));
  const checks = createChecks({ view: layout.address().port, sims: sims.address().port });
  const sim = async () => (await checks.run(() => {})).find((r) => r.check === 'sim');
  let got = await sim();
  assert.equal(got.verdict, 'did not run');
  assert.match(got.detail, /no Verilog yet/);
  fs.writeFileSync(path.join(job, 'source/waveform_gen.v'), 'module waveform_gen; endmodule\n'); // no restart
  got = await sim();
  assert.equal(got.verdict, 'did not run');
  assert.match(got.detail, /not built yet/);
});

test("the simulation server has nothing to show for a job", async (t) => {
  const job = newJob('plots');
  const port = 8697;
  const server = spawn('python3', [path.join(app, 'plots/sims/sims.py'), '--project', job, '--design', path.join(tmp, 'design'), '--port', String(port)], { stdio: 'ignore', detached: true });
  t.after(() => process.kill(-server.pid, 'SIGKILL'));
  let data;
  for (let i = 0; i < 50 && !data; i++) {
    await new Promise((r) => setTimeout(r, 200));
    data = await fetch(`http://127.0.0.1:${port}/data?tab=chip`).then((r) => r.json(), () => null);
  }
  assert.match(data.absent ?? '', /No simulation for this project/);
});

test('the digital sheet starts as ports only, and the build draws it without keeping it as hand work', async () => {
  const job = newJob('sheet');
  const sheet = fs.readFileSync(path.join(job, 'digital.kicad_sch'), 'utf8');
  assert.doesNotMatch(sheet, /sine|adder|register|\(symbol |\(wire |\(sheet /i);
  for (const port of ['clk', 'rst_n', 'en', 'mode', 'step', 'dout[7..0]', 'phase'])
    assert.ok(sheet.includes(`(hierarchical_label "${port}"`), port);
  assert.ok(!fs.existsSync(path.join(job, 'sine_rom.kicad_sch')), "the example's ROM sheet");
  for (const f of ['waveform_gen.v', 'sine_rom.v']) fs.copyFileSync(path.join(app, 'examples/chip/source', f), path.join(job, 'source', f));
  const notes = [];
  const changed = await drawDigital(job, (n) => notes.push(n));
  assert.ok(changed.includes('digital.kicad_sch'), changed.join());
  assert.deepEqual(notes, []);
  assert.deepEqual(fs.readdirSync(job).filter((f) => f.includes('.kept-')), []);
});

test('"place and route" is done only when the whole flow is, and every sub-step is named', () => {
  const job = newJob('stages');
  for (const f of ['waveform_gen.v', 'sine_rom.v']) fs.copyFileSync(path.join(app, 'examples/chip/source', f), path.join(job, 'source', f));
  fs.copyFileSync(path.join(app, 'examples/chip/source/bench/tb_waveform_gen.v'), path.join(job, 'source/bench/tb_waveform_gen.v'));
  const flow = path.join(tmp, 'fake-flow.sh'); // no place and route: folders only, then a failure
  fs.writeFileSync(flow, `#!/bin/sh
while [ "$1" != "--run-tag" ]; do shift; done
mkdir -p "runs/$2/06-yosys-synthesis"; sleep 2; mkdir "runs/$2/13-openroad-floorplan"; sleep 2
cp stages.json mid.json; mkdir "runs/$2/70-netgen-lvs"; exit 1
`, { mode: 0o755 });
  assert.throws(() => execFileSync(path.join(job, 'build'), { env: { ...process.env, ROCKET_LIBRELANE: flow }, stdio: 'pipe' }));
  const states = (file) => Object.fromEntries(JSON.parse(fs.readFileSync(path.join(job, 'out', file))).stages.map((s) => [s.name, s.state]));
  assert.equal(states('mid.json')['place and route'], 'running');
  assert.equal(states('mid.json').synthesis, 'done');
  const end = states('stages.json');
  assert.equal(end['place and route'], 'FAIL');
  assert.ok("the flow's LVS" in end, Object.keys(end).join());
});

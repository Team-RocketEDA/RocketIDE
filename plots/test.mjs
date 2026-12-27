// SPDX-License-Identifier: GPL-3.0-or-later
// Tests for signals.ts: the plot text box, which curves a spec draws, the runs of a results object,
// and name completion. The results object below is made up for this test; it is not simulation output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeSpec, parseSpec, curvesOf, runsOf, completions, complete } from './signals.ts';
import { INSET, over, reconcile } from './place.ts';

// made-up results, shaped like the sims server's /data answer
const made = {
  runs: [
    {
      title: 'Recorded on 3 Nov 2026: Buck start-up',
      source: 'made-up',
      parts: 'Ideal parts. Made up for this test.',
      plots: [
        { x: 'time, µs', y: 'volts', series: [
          { name: 'DAC output', label: 'DAC output', net: 'vdac', wire: 'vout', points: [[0, 0], [10, 5]] },
          { name: 'vin', points: [[0, 12], [10, 12]] },
        ] },
        { x: 'time, µs', y: 'amps', series: [{ name: 'iout', points: [[0, 0], [10, 1]] }] },
      ],
    },
    {
      title: 'Chip: ramp',
      parts: 'Transistor-level.',
      plots: [{ x: 'time, µs', y: 'volts', series: [{ name: 'vramp', points: [[0, 0], [5, 1]] }] }],
    },
  ],
  stale: ['x'],
};

// hand-made run with two x-like signals, so the pairing rules can be checked
const run = {
  key: 'k', title: 't', what: '', age: '', base: 'time',
  signals: [
    { id: 'k/time', name: 'time', unit: 'µs', values: [0, 10] },
    { id: 'k/ramp', name: 'ramp', unit: 'V', values: [0, 1] },
    { id: 'k/vout', name: 'vout', unit: 'V', values: [0, 5] },
    { id: 'k/iout', name: 'iout', unit: 'A', values: [0, 1] },
  ],
};
const pairs = (r) => r.curves.map((c) => [c.x.name, c.y.name]);

test('text box: writeSpec and parseSpec round trip', () => {
  const spec = { run: 'Buck start-up', x: ['time'], y: ['vout', 'iout'] };
  assert.equal(writeSpec(spec), 'plot: Buck start-up\nx: time\ny: vout, iout');
  assert.deepEqual(parseSpec(writeSpec(spec)), spec);
});

test('text box: a box not beginning "plot:" is not a plot; an empty x list is []', () => {
  assert.equal(parseSpec('hello\nplot: late'), null);
  assert.equal(parseSpec('note\nx: time'), null);
  assert.deepEqual(parseSpec('plot: Buck\nx: \ny: vout'), { run: 'Buck', x: [], y: ['vout'] });
});

test('curvesOf: no x means the run base; one x is shared by every y', () => {
  const none = curvesOf(run, { run: 'k', x: [], y: ['vout', 'iout'] });
  assert.deepEqual(pairs(none), [['time', 'vout'], ['time', 'iout']]);
  assert.deepEqual(none.problems, []);
  assert.deepEqual(pairs(curvesOf(run, { run: 'k', x: ['ramp'], y: ['vout', 'iout'] })), [['ramp', 'vout'], ['ramp', 'iout']]);
});

test('curvesOf: x paired in order; too many y or too many x is reported and the rest drawn', () => {
  const paired = curvesOf(run, { run: 'k', x: ['time', 'ramp'], y: ['vout', 'iout'] });
  assert.deepEqual(pairs(paired), [['time', 'vout'], ['ramp', 'iout']]);
  assert.deepEqual(paired.problems, []);
  const moreY = curvesOf(run, { run: 'k', x: ['time', 'ramp'], y: ['vout', 'iout', 'ramp'] });
  assert.deepEqual(pairs(moreY), [['time', 'vout'], ['ramp', 'iout']]);
  assert.deepEqual(moreY.problems, [{ axis: 'y', name: 'ramp', why: 'no x for it: give one x, or one per y' }]);
  const moreX = curvesOf(run, { run: 'k', x: ['time', 'ramp', 'time'], y: ['vout', 'iout'] });
  assert.deepEqual(pairs(moreX), [['time', 'vout'], ['ramp', 'iout']]);
  assert.deepEqual(moreX.problems, [{ axis: 'x', name: 'time', why: 'no y for it' }]);
});

test('curvesOf: an unknown name is reported and the rest drawn; names match ignoring case', () => {
  const unknown = curvesOf(run, { run: 'k', x: [], y: ['vout', 'nope', 'iout'] });
  assert.deepEqual(pairs(unknown), [['time', 'vout'], ['time', 'iout']]);
  assert.deepEqual(unknown.problems, [{ axis: 'y', name: 'nope', why: 'no result for it in this run' }]);
  assert.deepEqual(pairs(curvesOf(run, { run: 'k', x: ['TIME'], y: ['VOUT'] })), [['time', 'vout']]);
});

test('runsOf: runs, series, units, age and key from the made-up results', () => {
  const runs = runsOf(made);
  assert.equal(runs.length, 2);
  const [buck, ramp] = runs;
  assert.equal(buck.key, 'Buck start-up');
  assert.equal(buck.what, 'ideal parts');
  assert.equal(buck.age, 'recorded 3 Nov');
  assert.equal(buck.base, 'time');
  assert.deepEqual(buck.signals.map((s) => [s.name, s.unit]), [['time', 'µs'], ['vout', 'V'], ['vin', 'V'], ['iout', 'A']]);
  assert.deepEqual(buck.signals[0].values, [0, 10]);
  assert.deepEqual(buck.signals[1].values, [0, 5]);
  assert.equal(ramp.key, 'Chip');
  assert.equal(ramp.age, 'older than the source');
  assert.equal(ramp.what, 'transistor level');
  assert.deepEqual(ramp.signals.map((s) => s.name), ['time', 'vramp']);
});

test('completions and complete: the wire name is inserted, the long name only helps to find it', () => {
  const [buck] = runsOf(made);
  const names = (typed) => completions(typed, buck).map((s) => s.name);
  assert.deepEqual(names('vo'), ['vout']);
  assert.deepEqual(names('dac'), ['vout']);
  assert.equal(completions('vo', buck)[0].hint, 'DAC output, vdac in the simulation');
  assert.deepEqual(names('vout, v'), ['vin']);
  assert.deepEqual(names('vout'), []);
  assert.deepEqual(completions('vo', undefined), []);
  assert.equal(complete('vout, v', 'vin'), 'vout, vin');
  assert.equal(complete('', 'time'), 'time');
});

test('an x left empty is written as time, never as nothing', () => {
  assert.equal(writeSpec({ run: 'k', x: [], y: ['vout'] }), 'plot: k\nx: time\ny: vout');
});

test('a signal is typed by its wire, its deck node or its long name, and is shown by its wire', () => {
  const [buck] = runsOf(made);
  for (const name of ['vout', 'VDAC', 'dac output'])
    assert.deepEqual(curvesOf(buck, { run: buck.key, x: [], y: [name] }).curves.map((c) => c.y.name), ['vout'], name);
  assert.deepEqual(completions('vda', buck).map((s) => [s.name, s.hint]), [['vout', 'DAC output, vdac in the simulation']]);
});

test('overlays: exactly one per plot box, whatever happens to the sheet', () => {
  const laid = new Map();
  let made = 0;
  const gone = [];
  const step = (boxes) => reconcile(boxes, laid, (box) => `${box}#${++made}`, (entry) => gone.push(entry));
  step(['a']);
  step(['a']); // a repaint, a pan, a zoom
  assert.deepEqual([...laid.values()], ['a#1']);
  step(['a', 'b', 'b']); // the same box listed twice still gets one
  assert.deepEqual([...laid.values()], ['a#1', 'b#2']);
  step([]); // another sheet, or another window in front
  assert.equal(laid.size, 0);
  step(['a', 'b']); // and back
  assert.deepEqual([...laid.values()], ['a#3', 'b#4']);
  assert.deepEqual(gone, ['a#1', 'b#2']);
});

test('overlays: aligned with the box, inset for the editor to take hold of it', () => {
  const view = { x: 100, y: 50, k: 0.5 };
  const rect = over({ x: 200, y: 100 }, { x: 600, y: 300 }, view, 1, { x: 10, y: 20 });
  assert.deepEqual(rect, { x: 210 + INSET, y: 120 + INSET, w: 200 - 2 * INSET, h: 100 - 2 * INSET });
  // drawn from the other corner, and on a screen of two device pixels per CSS pixel
  assert.deepEqual(over({ x: 600, y: 300 }, { x: 200, y: 100 }, view, 1, { x: 10, y: 20 }), rect);
  assert.equal(over({ x: 200, y: 100 }, { x: 600, y: 300 }, view, 0.5, { x: 0, y: 0 }).x, 100 + INSET);
});

test('sims() waits for runs still going, then prints every check, the recorded one too', async () => {
  let asked = 0;
  const done = {
    runs: [{ title: 'Made up: a check', summary: 'made-up summary', status: 'pass' }],
    recorded: [{ title: 'Made up replay', source: 'Recorded on 1 Jan 2000, not run now.', summary: 'made-up', status: 'fail' }],
  };
  const server = createServer((req, res) => {
    const tab = new URL(req.url, 'http://x').searchParams.get('tab');
    // the chip answers "nothing" twice, as during the first runs after a start
    const body = tab === 'chip' && asked++ < 2 ? { nothing: 'Running the simulations...' } : tab === 'chip' ? done : {};
    res.end(JSON.stringify(body));
  });
  await new Promise((listening) => server.listen(0, '127.0.0.1', listening));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sims-'));
  const code = fileURLToPath(new URL('../code', import.meta.url));
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ROCKETEDA_PROJECT: project, ROCKET_SIMS_PORT: String(server.address().port), ROCKETEDA_WAIT_S: '0.05' };
  const out = await new Promise((resolve, reject) =>
    execFile('python3', ['-c', 'import sys; sys.path.insert(0, sys.argv[1]); import console; console.sims()', code], { env }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    ),
  );
  server.close();
  assert.match(out, /still running/);
  assert.match(out, /PASS\s+Made up: a check/);
  assert.match(out, /FAIL\s+\[recorded\] Made up replay/);
});

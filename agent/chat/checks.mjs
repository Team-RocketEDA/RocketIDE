// SPDX-License-Identifier: MIT
// DRC, LVS and simulation side by side, on the drawing as it is on screen. The layout server
// writes a snapshot of the unsaved layout into a temporary folder; the person's file is not
// touched. A check that did not run says so: only the tool's own PASS is ever shown as PASS.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const LIMIT_MS = 240_000;
export const CHECKS = { drc: 'Design rules (DRC)', lvs: 'Layout matches schematic (LVS)', sim: 'Simulation' };
const not = (why) => ({ verdict: 'did not run', detail: String(why).trim().split('\n').pop().slice(0, 300) });

function engine(request, signal) {
  const root = process.env.ROCKET_ENGINE || path.resolve(here, '../../engine');
  const python = path.join(root, '.venv/bin/python');
  if (!fs.existsSync(python)) return not(`the check engine is not set up in ${root}`);
  const env = { ...process.env, ROCKET_ENGINE: root, PYTHONDONTWRITEBYTECODE: '1' };
  delete env.DISPLAY;
  delete env.WAYLAND_DISPLAY;
  return new Promise((resolve) => {
    // its own process group, so that stopping it also stops Magic, Netgen and KLayout under it
    const child = spawn(python, [path.resolve(here, '../../engine/bridge/engine.py')], { env, detached: true });
    let out = '';
    let errors = '';
    let why = '';
    const stop = (reason) => {
      why = reason;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => stop('it took too long'), LIMIT_MS);
    const abort = () => stop('it was stopped');
    signal.addEventListener('abort', abort);
    if (signal.aborted) abort();
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (errors = (errors + c).slice(-2000)));
    const done = (result) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      resolve(result);
    };
    child.on('error', (error) => done(not(error.message)));
    child.on('close', () => {
      if (why) return done(not(why));
      try {
        const got = JSON.parse(out.trim().split('\n').pop());
        if (got.verdict === 'PASS') return done({ verdict: 'PASS', detail: '' });
        if (got.verdict === 'FAIL') {
          const first = got.findings?.[0];
          const said = first?.message ?? first?.description ?? first?.rule ?? '';
          return done({ verdict: 'FAIL', detail: `${got.findings?.length ?? 0} finding(s). ${said}`.trim().slice(0, 300) });
        }
        return done(not(got.log || got.error || errors || 'the engine gave no verdict'));
      } catch {
        return done(not(errors || 'the engine gave no answer'));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(`${JSON.stringify(request)}\n`);
  });
}

// The simulations run the project's code and analog decks. They do not read the drawing.
async function simulation(port, signal) {
  try {
    const got = await fetch(`http://127.0.0.1:${port}/run?tab=chip`, {
      method: 'POST',
      signal: AbortSignal.any([signal, AbortSignal.timeout(LIMIT_MS)]),
    });
    const record = await got.json();
    if (record.error || record.absent || record.nothing) return not(record.error || record.absent || record.nothing);
    const runs = record.runs ?? [];
    if (!runs.length) return not('the simulation gave no result');
    const failed = runs.find((r) => r.status === 'fail');
    if (failed) return { verdict: 'FAIL', detail: `${failed.title}: ${failed.summary ?? ''}`.slice(0, 300) };
    const old = runs.filter((r) => r.why_recorded).length;
    if (old) return not(`${old} of ${runs.length} could not be run here and show an older result`);
    return { verdict: 'PASS', detail: '' };
  } catch (error) {
    return not(signal.aborted ? 'it was stopped' : `the simulation server did not answer (${error.message})`);
  }
}

export function createChecks({ view, sims }) {
  let running = null; // one set at a time

  const layout = async (route) => {
    const got = await fetch(`http://127.0.0.1:${view}/api/${route}`, { signal: AbortSignal.timeout(20_000) });
    if (!got.ok) throw new Error(`the layout server answered ${got.status}`);
    return got.json();
  };
  const revision = async () => {
    try {
      return (await layout('revision')).revision;
    } catch {
      return null;
    }
  };

  // `tell(event)` gets one event per check as it starts and as it ends.
  async function run(tell, signal) {
    running?.abort();
    const mine = (running = new AbortController());
    const stopped = AbortSignal.any([mine.signal, ...(signal ? [signal] : [])]);
    let shot;
    try {
      shot = await layout('snapshot');
    } catch (error) {
      shot = { error: error.message };
    }
    const netlist = shot.file && path.join(shot.root, 'netlist', `${shot.stem}.pnl.v`);
    const jobs = {
      drc: () => (shot.file ? engine({ id: 1, op: 'drc', target: shot.file, options: {} }, stopped) : not(shot.error)),
      lvs: () => {
        if (!shot.file) return not(shot.error);
        if (!fs.existsSync(netlist)) return not(`the project has no netlist/${shot.stem}.pnl.v to compare with`);
        return engine({ id: 1, op: 'lvs', target: shot.file, options: { schematic: netlist, cell: shot.stem } }, stopped);
      },
      sim: () => simulation(sims, stopped),
    };
    const results = await Promise.all(
      Object.entries(jobs).map(async ([check, job]) => {
        const start = Date.now();
        const usesDrawing = check !== 'sim';
        tell({ check, title: CHECKS[check], state: 'running', revision: shot.revision ?? null });
        const result = await job();
        const now = usesDrawing ? await revision() : null;
        const done = {
          check,
          title: CHECKS[check],
          state: 'done',
          ...result,
          revision: shot.revision ?? null,
          outdated: usesDrawing && !!shot.revision && now !== shot.revision,
          usesDrawing,
          seconds: Math.round((Date.now() - start) / 1000),
        };
        tell(done);
        return done;
      }),
    );
    if (shot.folder) fs.rmSync(shot.folder, { recursive: true, force: true });
    if (running === mine) running = null;
    return results;
  }

  return { run, revision };
}

export const line = (r) =>
  `${r.title}: ${r.verdict}${r.outdated ? ' (OUTDATED: the drawing changed during the check)' : ''}` +
  `${r.usesDrawing ? '' : ' (runs the code, not this drawing)'}, ${r.seconds} s${r.detail ? `. ${r.detail}` : ''}`;

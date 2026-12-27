// The chip layout's two hooks on the file server.  node --test app/ziro/src/layout/server.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { layoutVitePlugin } from './server.mjs';

const source = process.env.ROCKET_TEST_GDS || path.join(import.meta.dirname, '../../examples/chip/layout/waveform_gen.gds');

function chip({ built = true } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rocket-chip-'));
  fs.writeFileSync(path.join(folder, 'rocket.json'), JSON.stringify({ type: 'chip', gds: 'layout/chip.gds' }));
  const top = path.join(folder, 'chip.kicad_sch');
  fs.writeFileSync(top, '(kicad_sch)');
  if (built) {
    fs.mkdirSync(path.join(folder, 'layout'));
    fs.copyFileSync(source, path.join(folder, 'layout/chip.gds'));
  }
  const handlers = [];
  layoutVitePlugin({ designs: new Map([['chip', top]]) }).configureServer({
    middlewares: { use: (handle) => handlers.push(handle) },
  });
  /** One request; `behind` stands for the file server. */
  const ask = (method, url, behind = (res) => (res.writeHead(200, {}), res.end('{}'))) => {
    const res = { code: 0, body: '', writeHead(code) { this.code = code; return this; }, end(body) { this.body = String(body ?? ''); } };
    handlers[0]({ method, url }, res, () => behind(res));
    return res;
  };
  return { folder, ask, gds: path.join(folder, 'layout/chip.gds'), board: path.join(folder, 'chip.kicad_pcb') };
}

test('opening a chip project writes its board from the GDS, and says it is a chip', () => {
  const { folder, ask, gds, board } = chip();
  assert.deepEqual(JSON.parse(ask('GET', '/api/layout?doc=chip').body), { type: 'chip', gds });
  assert.equal(ask('GET', '/api/project?doc=chip').code, 200);
  assert.match(fs.readFileSync(board, 'utf8'), /"In1.Cu" signal "met1/);
  fs.rmSync(folder, { recursive: true });
});

test('a save reaches the GDS before it is answered; one that cannot is answered as failed', () => {
  const { folder, ask, gds, board } = chip();
  ask('GET', '/api/project?doc=chip');
  const first = fs.readFileSync(gds);
  const saving = (extra) => (res) => {
    fs.writeFileSync(board, fs.readFileSync(board, 'utf8').trimEnd().slice(0, -1) + `${extra}\n)\n`);
    res.writeHead(200, {});
    res.end('{"saved":[]}');
  };
  const rect = '(gr_rect (start 0.01 -0.011) (end 0.012 -0.01) (layer "In1.Cu") (uuid "u1"))';
  const good = ask('POST', '/api/save?doc=chip', saving(rect));
  assert.equal(good.code, 200, good.body);
  assert.notDeepEqual(fs.readFileSync(gds), first);
  const bad = ask('POST', '/api/save?doc=chip', saving('(gr_text "x" (layer "In1.Cu") (uuid "u2"))'));
  assert.equal(bad.code, 422);
  assert.match(JSON.parse(bad.body).error, /cannot write this to GDS/);
  fs.rmSync(folder, { recursive: true });
});

test('a chip with no layout yet stays without one: nothing copied, no board made, no GDS from a save', () => {
  const { folder, ask, gds, board } = chip({ built: false });
  assert.deepEqual(JSON.parse(ask('GET', '/api/layout?doc=chip').body), { type: 'chip', gds });
  assert.equal(ask('GET', '/api/project?doc=chip').code, 200);
  assert.ok(!fs.existsSync(gds) && !fs.existsSync(board));
  const saved = ask('POST', '/api/save?doc=chip', (res) => (res.writeHead(200, {}), res.end('{"saved":[]}')));
  assert.equal(saved.code, 200, saved.body);
  assert.ok(!fs.existsSync(gds));
  fs.rmSync(folder, { recursive: true });
});

test('a board project is left alone', () => {
  const { folder, ask, board } = chip();
  fs.rmSync(path.join(folder, 'rocket.json'));
  assert.deepEqual(JSON.parse(ask('GET', '/api/layout?doc=chip').body), { type: 'board' });
  ask('GET', '/api/project?doc=chip');
  assert.ok(!fs.existsSync(board));
  fs.rmSync(folder, { recursive: true });
});

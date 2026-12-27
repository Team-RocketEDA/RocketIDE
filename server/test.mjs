// SPDX-License-Identifier: MIT
// What the app's file server must get right. Run ./setup first, then node --test server/test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { projects } from '../designer/src/rocket/saves.ts';
import { boardEditor, writer } from './writes.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = 8177;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schematic-'));
const folder = path.join(root, 'design');
const top = path.join(folder, 'top.kicad_sch');
const sheet = (file) => `(kicad_sch (sheet (property "Sheetfile" "${file}")))\n`;
let server;

function ask(method, url, { body, host = `127.0.0.1:${port}`, type = 'application/json', origin } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host, ...(body && { 'Content-Type': type }), ...(origin && { Origin: origin }) };
    const request = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (response) => {
      let text = '';
      response.on('data', (chunk) => (text += chunk));
      response.on('end', () => resolve({ code: response.statusCode, headers: response.headers, text }));
    });
    request.on('error', reject);
    request.end(body);
  });
}
// As the page does, a save says what it was given (`base`); here that is what is on disk now.
const given = (name) => {
  const full = path.resolve(folder, name);
  return fs.existsSync(full) && fs.statSync(full).isFile() ? fs.readFileSync(full, 'utf8') : null;
};
const save = (files, extra) =>
  ask('POST', '/api/save?doc=top', { body: JSON.stringify({ files: files.map((f) => ({ base: given(f.name), ...f })) }), ...extra });

before(async () => {
  fs.mkdirSync(path.join(folder, 'blocks'), { recursive: true });
  fs.writeFileSync(top, sheet('blocks/a.kicad_sch') + sheet('../outside.kicad_sch'));
  fs.writeFileSync(path.join(folder, 'blocks/a.kicad_sch'), sheet('b.kicad_sch'));
  fs.writeFileSync(path.join(folder, 'blocks/b.kicad_sch'), '(kicad_sch)\n');
  fs.writeFileSync(path.join(root, 'outside.kicad_sch'), 'untouched\n');
  // the design is opened through a linked folder, as some people keep their projects
  fs.symlinkSync(folder, path.join(root, 'linked'));
  const opened = path.join(root, 'linked', 'top.kicad_sch');
  server = spawn(process.execPath, [path.join(here, 'serve.mjs'), '--port', String(port), '--file', opened], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => String(d).includes('rocket: http') && resolve());
    server.on('exit', (code) => reject(new Error(`server stopped: ${code}`)));
  });
});
after(() => {
  server.kill();
  fs.rmSync(root, { recursive: true, force: true });
});

test('gives the sheets the design reaches, and none outside its folder', async () => {
  const answer = await ask('GET', '/api/project?doc=top');
  assert.deepEqual(JSON.parse(answer.text).files.map((f) => f.name), ['top.kicad_sch', 'blocks/a.kicad_sch', 'blocks/b.kicad_sch']);
  assert.equal((await ask('GET', '/api/project?doc=other')).code, 404);
});

test('gives the model files the sheets name, and none outside the folder', async () => {
  const b = path.join(folder, 'blocks/b.kicad_sch');
  const was = fs.readFileSync(b, 'utf8');
  fs.mkdirSync(path.join(folder, 'models'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'models/a.spice'), '* a\n');
  fs.writeFileSync(path.join(folder, 'models/raw.spice'), '* raw\n');
  fs.writeFileSync(path.join(folder, 'models/stim.cir'), '* stim\n');
  fs.writeFileSync(path.join(root, 'secret.spice'), 'no\n');
  fs.writeFileSync(b, '(kicad_sch (symbol (property "Sim.Library" "models/a.spice") (property "Sim.Params" "type=X lib=${KIPRJMOD}/models/raw.spice model=demo")) (text ".tran 1u 1m\\n.include \\"models/stim.cir\\"\\n.include \\"../secret.spice\\"" (at 0 0 0)))\n');
  try {
    const names = JSON.parse((await ask('GET', '/api/project?doc=top')).text).files.map((f) => f.name);
    assert.deepEqual(names.filter((n) => !n.endsWith('.kicad_sch')), ['models/a.spice', 'models/stim.cir', 'models/raw.spice']);
  } finally {
    fs.writeFileSync(b, was);
    fs.rmSync(path.join(folder, 'models'), { recursive: true });
  }
});

// The worker leaves the board black in a narrow pane. No browser here: this holds our switch and ZIRO's.
test('draws the board without Rocket\'s render worker', () => {
  const ours = fs.readFileSync(path.join(here, '../designer/src/rocket/disk.ts'), 'utf8');
  assert.match(ours, /localStorage\.setItem\('ze\.renderWorker', '0'\);/);
  const host = path.join(here, '../pcbnew/browser/render_worker_host.ts');
  assert.match(fs.readFileSync(host, 'utf8'), /localStorage\.getItem\('ze\.renderWorker'\) !== '0'/);
});

test('lets the browser fetch nothing from outside', async () => {
  const policy = (await ask('GET', '/')).headers['content-security-policy'];
  assert.match(policy, /default-src 'self'/);
  // every source named is the page itself, data it holds, or this machine
  const sources = policy.split(';').flatMap((rule) => rule.trim().split(/\s+/).slice(1));
  assert.deepEqual(sources.filter((s) => !/^('[a-z-]+'|data:|blob:|(http|ws):\/\/127\.0\.0\.1:\*)$/.test(s)), []);
});

test('answers only to this computer and its own page', async () => {
  const good = [{ name: 'top.kicad_sch', text: 'x' }];
  assert.equal((await ask('GET', '/api/project', { host: 'example.com' })).code, 403);
  assert.equal((await save(good, { origin: 'http://example.com' })).code, 403);
  assert.equal((await save(good, { type: 'text/plain' })).code, 403);
  assert.notEqual(fs.readFileSync(top, 'utf8'), 'x');
});

test('writes only schematic and project files inside the folder, all or none', async () => {
  const before_ = fs.readFileSync(top, 'utf8');
  for (const name of ['../outside.kicad_sch', '/etc/x.kicad_sch', 'notes.txt', 'top.kicad_prl']) {
    const answer = await save([{ name: 'top.kicad_sch', text: 'changed' }, { name, text: 'bad' }]);
    assert.equal(answer.code, 400, name);
  }
  assert.equal(fs.readFileSync(top, 'utf8'), before_);
  assert.equal(fs.readFileSync(path.join(root, 'outside.kicad_sch'), 'utf8'), 'untouched\n');
  fs.symlinkSync(path.join(root, 'outside.kicad_sch'), path.join(folder, 'link.kicad_sch'));
  assert.equal((await save([{ name: 'link.kicad_sch', text: 'bad' }])).code, 400);
});

test('saves a sheet and the top together', async () => {
  const files = [{ name: 'top.kicad_sch', text: 'one' }, { name: 'blocks/a.kicad_sch', text: 'two' }];
  assert.equal((await save(files, { origin: `http://127.0.0.1:${port}` })).code, 200);
  assert.equal(fs.readFileSync(top, 'utf8') + fs.readFileSync(path.join(folder, 'blocks/a.kicad_sch'), 'utf8'), 'onetwo');
});

test('refuses to save over a file changed on disk since it was opened, and writes none of them', async () => {
  const sheetB = path.join(folder, 'blocks/b.kicad_sch');
  const opened = { top: fs.readFileSync(top, 'utf8'), b: fs.readFileSync(sheetB, 'utf8') };
  fs.writeFileSync(sheetB, 'edited by someone else\n');
  const mine = [{ name: 'top.kicad_sch', text: 'mine', base: opened.top }, { name: 'blocks/b.kicad_sch', text: 'mine', base: opened.b }];
  const answer = await save(mine);
  assert.equal(answer.code, 409);
  assert.deepEqual(JSON.parse(answer.text).changed, ['blocks/b.kicad_sch']);
  assert.equal(fs.readFileSync(top, 'utf8'), opened.top);
  assert.equal(fs.readFileSync(sheetB, 'utf8'), 'edited by someone else\n');
  // a file that was deleted, or that appeared, since the page opened is a change too
  assert.equal((await save([{ name: 'blocks/gone.kicad_sch', text: 'mine', base: 'was here' }])).code, 409);
  assert.equal((await save([{ name: 'blocks/b.kicad_sch', text: 'mine', base: null }])).code, 409);
});

test('neither reads nor writes through a link that leads out of the folder', async () => {
  const outside = path.join(root, 'outside.kicad_sch');
  const elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.symlinkSync(elsewhere, path.join(folder, 'ld'));
  assert.equal((await save([{ name: 'ld/new.kicad_sch', text: 'bad' }])).code, 400);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  // a link left where the file is staged is replaced, not written through
  fs.symlinkSync(outside, `${top}.saving`);
  assert.equal((await save([{ name: 'top.kicad_sch', text: 'staged' }])).code, 200);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'untouched\n');
  assert.equal(fs.readFileSync(top, 'utf8'), 'staged');
  const kept = fs.readFileSync(top, 'utf8');
  fs.symlinkSync(outside, path.join(folder, 'away.kicad_sch'));
  fs.writeFileSync(top, sheet('away.kicad_sch'));
  const answer = await ask('GET', '/api/project?doc=top');
  assert.equal(answer.code, 400);
  assert.match(JSON.parse(answer.text).error, /away\.kicad_sch is a link/);
  fs.writeFileSync(top, kept);
});

test('changes no file when one of them cannot be written', async () => {
  const kept = fs.readFileSync(top, 'utf8');
  fs.mkdirSync(path.join(folder, 'blocks/b.kicad_sch.saving')); // the second file cannot be staged
  const answer = await save([{ name: 'top.kicad_sch', text: 'first' }, { name: 'blocks/b.kicad_sch', text: 'second' }]);
  assert.equal(answer.code, 400);
  assert.equal(fs.readFileSync(top, 'utf8'), kept);
  assert.equal(fs.existsSync(`${top}.saving`), false);
  fs.rmdirSync(path.join(folder, 'blocks/b.kicad_sch.saving'));
});

test('keeps the ERC severities the editor left out of the project file', async () => {
  const file = path.join(folder, 'top.kicad_pro');
  const severities = (text) => JSON.parse(text).erc.rule_severities;
  fs.writeFileSync(file, JSON.stringify({ erc: { rule_severities: { pin_to_pin: 'error', bus_label_syntax: 'warning' } } }));
  const sent = JSON.stringify({ erc: { rule_severities: { pin_to_pin: 'ignore' } } });
  const answer = await save([{ name: 'top.kicad_pro', text: sent }]);
  assert.equal(answer.code, 200);
  assert.deepEqual(severities(fs.readFileSync(file, 'utf8')), { pin_to_pin: 'ignore', bus_label_syntax: 'warning' });
  // the page is told what is on disk now, so its next save is not taken for someone else's change
  const base = JSON.parse(answer.text).written['top.kicad_pro'];
  assert.equal(base, fs.readFileSync(file, 'utf8'));
  assert.equal((await save([{ name: 'top.kicad_pro', text: sent, base }])).code, 200);
  assert.deepEqual(severities(fs.readFileSync(file, 'utf8')), { pin_to_pin: 'ignore', bus_label_syntax: 'warning' });
});

test('serves one bundled symbol with what it extends, and says when it has none', async () => {
  const answer = await ask('GET', '/symbols/Amplifier_Operational/TL072.kicad_sym');
  assert.equal(answer.code, 200);
  const names = [...answer.text.matchAll(/^\t\(symbol "([^"]+)"/gm)].map((m) => m[1]);
  assert.equal(names.at(-1), 'TL072');
  const parent = answer.text.match(/\(extends "([^"]+)"\)/)?.[1];
  assert.deepEqual(names, parent ? [parent, 'TL072'] : ['TL072']);
  assert.equal([...answer.text].filter((c) => c === '(').length, [...answer.text].filter((c) => c === ')').length);
  for (const url of ['/symbols/Device/No_Such.kicad_sym', '/symbols/..%2F..%2Fx/R.kicad_sym', '/symbols/%E0%A4%A/R.kicad_sym', '/symbols/No_Such.kicad_sym'])
    assert.equal((await ask('GET', url)).code, 404, url);
});

test('shows the licence of the editor it serves', async () => {
  const answer = await ask('GET', '/licence');
  assert.equal(answer.code, 200);
  assert.match(answer.text, /GNU GENERAL PUBLIC LICENSE/);
});

const pro = { name: 'd.kicad_pro', text: '{}' };
const prl = { name: 'd.kicad_prl', text: '{}' };

/** A board page: what it wrote, and how often it said that a setting was lost. */
function boardPage() {
  const seen = { written: [], lost: 0 };
  const editor = boardEditor((board) => seen.written.push(board), () => seen.lost++);
  return { editor, seen };
}

test('says that a board setting is not saved, and nothing on a plain Save', async () => {
  const { editor, seen } = boardPage();
  // ZIRO's Save: the board, then its view settings in the same turn
  editor.onSaveBoard('board 1');
  editor.onPersistFiles([pro, prl]);
  await null;
  assert.equal(seen.lost, 0);
  // Board Setup's OK: the settings first, then the board
  editor.onPersistFiles([pro]);
  editor.onSaveBoard('board 2');
  assert.equal(seen.lost, 1);
  assert.deepEqual(seen.written, ['board 1', 'board 2']);
  await null;
  // net colours and the like change the settings alone; view settings alone are nobody's loss
  editor.onPersistFiles([pro]);
  editor.onPersistFiles([prl]);
  assert.equal(seen.lost, 2);
});

test('writes only its own files for a settings dialog, and the unsaved sheets too for Save', async () => {
  const sent = [];
  const sheetFile = { name: 'sheet.kicad_sch', text: 'edited, not saved' };
  const write = writer(() => [sheetFile], async (files) => void sent.push(files.map((f) => f.name)));
  await write([pro, prl], false);
  assert.deepEqual(sent.at(-1), ['d.kicad_pro']);
  write([{ name: 'top.kicad_sch', text: 'top' }]); // a Save hands over one sheet at a time
  await write([{ name: 'other.kicad_sch', text: 'other' }]);
  assert.deepEqual(sent.at(-1), ['top.kicad_sch', 'other.kicad_sch', 'sheet.kicad_sch']);
  await write([pro], false); // and the next dialog is on its own again
  assert.deepEqual(sent.at(-1), ['d.kicad_pro']);
  await write([prl], false);
  assert.equal(sent.length, 3);
});

test('a Save writes its own project only, also with a same-named sheet in another', async (t) => {
  const two = fs.mkdtempSync(path.join(os.tmpdir(), 'rocket-two-'));
  const texts = {};
  for (const name of ['chip', 'board']) {
    fs.mkdirSync(path.join(two, name));
    texts[name] = { [`${name}.kicad_sch`]: sheet('digital.kicad_sch'), 'digital.kicad_sch': `(kicad_sch) ; ${name}\n` };
    for (const [file, text] of Object.entries(texts[name])) fs.writeFileSync(path.join(two, name, file), text);
  }
  const at = port + 1;
  const files = ['chip', 'board'].flatMap((name) => ['--file', path.join(two, name, `${name}.kicad_sch`)]);
  const other = spawn(process.execPath, [path.join(here, 'serve.mjs'), '--port', String(at), ...files], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => {
    other.kill();
    fs.rmSync(two, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    other.stdout.on('data', (d) => String(d).includes('rocket: http') && resolve());
    other.on('exit', (code) => reject(new Error(`server stopped: ${code}`)));
  });
  const onDisk = (name) => Object.fromEntries(fs.readdirSync(path.join(two, name)).sort().map((file) => [file, fs.readFileSync(path.join(two, name, file), 'utf8')]));
  const refused = [];
  // the page's bookkeeping, posting to the real server
  const disk = projects(
    async (project, changed) => {
      const answer = await fetch(`http://127.0.0.1:${at}/api/save?doc=${project}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: changed }) });
      const body = await answer.json();
      assert.equal(answer.status, 200, body.error);
      return body.written;
    },
    (project) => refused.push(project),
    writer,
  );
  for (const name of ['chip', 'board']) disk.read(name, Object.entries(texts[name]).map(([file, text]) => ({ name: file, text })));

  disk.note('chip', 'digital.kicad_sch', '(kicad_sch) ; chip edited\n');
  disk.note('board', 'digital.kicad_sch', '(kicad_sch) ; board edited\n');
  const chip = onDisk('chip');
  await disk.save('board', [{ name: 'board.kicad_sch', text: texts.board['board.kicad_sch'] }]);
  assert.deepEqual(onDisk('chip'), chip);
  assert.equal(onDisk('board')['digital.kicad_sch'], '(kicad_sch) ; board edited\n');

  const board = onDisk('board');
  await disk.save('chip', [{ name: 'chip.kicad_sch', text: texts.chip['chip.kicad_sch'] }]);
  assert.deepEqual(onDisk('board'), board);
  assert.equal(onDisk('chip')['digital.kicad_sch'], '(kicad_sch) ; chip edited\n');

  // a project made in ZIRO has no folder: nothing is written, and it is said once
  const all = [onDisk('chip'), onDisk('board')];
  disk.note('mine', 'digital.kicad_sch', 'mine');
  await Promise.all([disk.save('mine', [{ name: 'mine.kicad_sch', text: 'mine' }]), disk.save('mine', [{ name: 'digital.kicad_sch', text: 'mine' }])]);
  assert.deepEqual(refused, ['mine']);
  assert.deepEqual([onDisk('chip'), onDisk('board')], all);
});

test("a folder read again replaces what the store held: a file gone from disk is gone from it", async () => {
  const { mirror } = await import("../designer/src/rocket/saves.ts");
  const held = new Map([["top.kicad_sch", "old"], ["board.kicad_pcb", "another folder's"], ["board.kicad_dru", "my rules"], ["mine.kicad_sym", "my symbols"]]);
  const store = {
    list: async () => [...held.keys()].map((name) => ({ name })),
    remove: async (_id, name) => held.delete(name),
    update: async (_id, files) => files.forEach((file) => held.set(file.name, file.bytes)),
  };
  await mirror(store, "id", [{ name: "top.kicad_sch", bytes: "new" }]);
  assert.deepEqual([...held], [["top.kicad_sch", "new"], ["board.kicad_dru", "my rules"], ["mine.kicad_sym", "my symbols"]]);
});

test("the server watches no file: a start does not die when the machine's file watchers are used up", { skip: process.platform !== "linux" }, async () => {
  await new Promise((done) => setTimeout(done, 3000)); // chokidar adds its watches after the start
  const info = `/proc/${server.pid}/fdinfo`;
  const read = (fd) => { try { return fs.readFileSync(path.join(info, fd), "utf8"); } catch { return ""; } };
  const watches = fs.readdirSync(info).reduce((sum, fd) => sum + (read(fd).match(/^inotify wd:/gm)?.length ?? 0), 0);
  assert.equal(watches, 0);
});

// ZIRO reports a sheet in one format and its Save writes another, so after a Save the two never match as text.
const format = { original: (v) => `v1 ${v}\n`, reported: (v) => `v1 ${v}\n`, saved: (v) => `v2 ${v} added-defaults\n` };
const asEditorWrites = (sheet) => sheet; // like ZIRO, it keeps the format it was given
async function session() {
  const { projects, waiting } = await import('../designer/src/rocket/saves.ts');
  let held = () => {}; // what the editor has not reported yet: asked for before a Save is recorded
  const disk = projects(async () => ({}), () => {}, writer, () => held());
  const names = ['top.kicad_sch', 'sub.kicad_sch'];
  disk.read('chip', names.map((name) => ({ name, text: format.original('a') })));
  const report = (top, sub = 'a') => [top, sub].forEach((v, i) => disk.note('chip', names[i], format.reported(v)));
  const save = (top, sub = 'a') => disk.save('chip', [top, sub].map((v, i) => ({ name: names[i], text: format.saved(v) })));
  const unsaved = () => {
    const book = disk.book('chip');
    return [...book.unsaved].filter(([name, text]) => waiting(book, name, text, asEditorWrites)).map(([name]) => name);
  };
  report('a'); // opening the schematic
  const late = (top, sub = 'a') => {
    held = () => report(top, sub);
  };
  return { report, save, unsaved, late };
}

test('a Save before the editor has reported its last edit: no false "unsaved", and an undo still counts', async () => {
  const { report, save, unsaved, late } = await session();
  late('quick'); // the editor reports a second after the edit: the Save comes first
  await save('quick');
  report('quick'); // the late report
  assert.deepEqual(unsaved(), []);
  report('a'); // undo
  assert.deepEqual(unsaved(), ['top.kicad_sch']);
});

test('a Save of a second move that was not reported yet: undo of it is unsaved', async () => {
  const { report, save, unsaved, late } = await session();
  report('moved once');
  late('moved twice');
  await save('moved twice');
  report('moved once'); // undo of the second move: the file has both
  assert.deepEqual(unsaved(), ['top.kicad_sch']);
});

test('an edit made in the chat and saved twice is not called unsaved', async () => {
  const { report, save, unsaved } = await session();
  report('chat');
  assert.deepEqual(unsaved(), ['top.kicad_sch']);
  await save('chat');
  await save('chat');
  assert.deepEqual(unsaved(), []);
  report('chat'); // the editor reports every sheet again, when its window is left
  assert.deepEqual(unsaved(), []);
});

test('after a Save, only a later hand edit is unsaved, also when it is an undo', async () => {
  const { report, save, unsaved } = await session();
  report('hand');
  await save('hand');
  report('hand', 'moved');
  assert.deepEqual(unsaved(), ['sub.kicad_sch']);
  await save('hand', 'moved');
  report('a', 'moved'); // undo of the first edit: the file still has it
  assert.deepEqual(unsaved(), ['top.kicad_sch']);
});

test('refuses a sheet or project file of another project, either way, also under a name both have', async (t) => {
  const two = fs.mkdtempSync(path.join(os.tmpdir(), 'rocket-mixed-'));
  const root = (id, file) => `(kicad_sch (uuid "${id}") (sheet (property "Sheetfile" "${file}")))\n`;
  const leaf = (id) => `(kicad_sch (uuid "${id}"))\n`;
  const texts = {
    chip: { 'chip.kicad_sch': root('c0', 'power.kicad_sch'), 'power.kicad_sch': leaf('c1'), 'chip.kicad_pro': '{}\n' },
    board: { 'board.kicad_sch': root('c0', 'power.kicad_sch'), 'power.kicad_sch': leaf('b1'), 'board.kicad_pro': '{}\n' },
  };
  for (const [name, files] of Object.entries(texts)) {
    fs.mkdirSync(path.join(two, name));
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(two, name, file), text);
  }
  const at = port + 2;
  const args = ['chip', 'board'].flatMap((name) => ['--file', path.join(two, name, `${name}.kicad_sch`)]);
  const other = spawn(process.execPath, [path.join(here, 'serve.mjs'), '--port', String(at), ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => {
    other.kill();
    fs.rmSync(two, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    other.stdout.on('data', (d) => String(d).includes('rocket: http') && resolve());
    other.on('exit', (code) => reject(new Error(`server stopped: ${code}`)));
  });
  const all = () => Object.fromEntries(Object.keys(texts).map((name) => [name, Object.fromEntries(fs.readdirSync(path.join(two, name)).sort().map((file) => [file, fs.readFileSync(path.join(two, name, file), 'utf8')]))]));
  const before = all();
  const post = async (to, files) => (await fetch(`http://127.0.0.1:${at}/api/save?doc=${to}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files }) })).status;
  for (const [from, to] of [['chip', 'board'], ['board', 'chip']]) {
    const [own, proOfOther] = [`${to}.kicad_sch`, `${from}.kicad_pro`];
    const mine = { name: own, text: `${texts[to][own]}\n`, base: texts[to][own] };
    // over the sheet of the same name, as a new sheet, and as a new project file: nothing of the batch is written
    assert.equal(await post(to, [mine, { name: 'power.kicad_sch', text: texts[from]['power.kicad_sch'], base: texts[to]['power.kicad_sch'] }]), 400);
    assert.equal(await post(to, [mine, { name: `${from}.kicad_sch`, text: texts[from][`${from}.kicad_sch`], base: null }]), 400); // same uuid as its own top
    assert.equal(await post(to, [mine, { name: proOfOther, text: '{}\n', base: null }]), 400);
    assert.deepEqual(all(), before);
  }
  // its own sheet, edited, and a new one are still written
  assert.equal(await post('chip', [{ name: 'power.kicad_sch', text: '(kicad_sch (uuid "c1") (text "x"))\n', base: texts.chip['power.kicad_sch'] }, { name: 'new.kicad_sch', text: leaf('c9'), base: null }]), 200);
});

// The Verilog's drawn sheets are written by the generator itself; the window's copy of them is then old.
test('a Save after the digital sheets were drawn again still writes the other sheets, and not the drawn ones', async () => {
  const posted = [];
  const disk = projects(async (project, files) => (posted.push(...files.map((f) => f.name)), {}), () => {}, writer);
  disk.read('chip', [{ name: 'top.kicad_sch', text: 'old top' }, { name: 'digital.kicad_sch', text: 'old drawn' }]);
  disk.note('chip', 'digital.kicad_sch', 'edited before the redraw');
  disk.redrawn('chip', ['digital.kicad_sch']);
  disk.note('chip', 'digital.kicad_sch', 'reported after the redraw');
  await disk.save('chip', [{ name: 'top.kicad_sch', text: 'top with a new pin' }, { name: 'digital.kicad_sch', text: 'the old copy' }]);
  assert.deepEqual(posted, ['top.kicad_sch']);
  assert.equal(disk.book('chip').unsaved.size, 0);
});

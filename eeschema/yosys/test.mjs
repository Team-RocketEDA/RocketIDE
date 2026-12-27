// SPDX-License-Identifier: MIT
// The generated sheets against KiCad's own reading of them: node --test app/ziro/src/digital/test.mjs
// Needs yosys and kicad-cli on PATH (or YOSYS, KICAD_CLI).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { drawDigital } from './server.mjs';
import { digitalSheets } from './sheets.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const scratch = path.join(repo, 'build/digital'); // inside the worktree: a sandboxed kicad-cli sees it

/** The s-expression as nested arrays; quoted strings lose their quotes. */
function parse(text) {
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[()]|[^\s()"]+/g);
  let i = 0;
  const read = () => {
    const token = tokens[i++];
    if (token !== '(') return token.startsWith('"') ? token.slice(1, -1).replace(/\\(.)/g, '$1') : token;
    const list = [];
    while (tokens[i] !== ')') list.push(read());
    i++;
    return list;
  };
  return read();
}
const all = (node, name) => node.filter((c) => Array.isArray(c) && c[0] === name);
const one = (node, name) => all(node, name)[0]?.[1];

function netlist(rootSheet) {
  const out = path.join(path.dirname(rootSheet), 'out.net');
  execFileSync(process.env.KICAD_CLI || 'kicad-cli', ['sch', 'export', 'netlist', '--format', 'kicadsexpr', '-o', out, rootSheet], { stdio: 'pipe' });
  const tree = parse(fs.readFileSync(out, 'utf8'));
  return {
    parts: all(all(tree, 'components')[0], 'comp').map((c) => one(c, 'ref')),
    nets: all(all(tree, 'nets')[0], 'net').map((n) => all(n, 'node').map((p) => `${one(p, 'ref')}.${one(p, 'pin')}`).sort()),
  };
}
/** The device lines of KiCad's SPICE netlist: what a simulation of the chip would run. */
function spice(rootSheet) {
  const out = path.join(path.dirname(rootSheet), 'out.cir');
  execFileSync(process.env.KICAD_CLI || 'kicad-cli', ['sch', 'export', 'netlist', '--format', 'spice', '-o', out, rootSheet], { stdio: 'pipe' });
  return fs.readFileSync(out, 'utf8').split('\n').filter((l) => l && !/^[.*]/.test(l)).sort();
}

/** KiCad's own electrical rule check, every severity: the violations by kind. */
function erc(rootSheet) {
  const out = path.join(path.dirname(rootSheet), 'out.erc.json');
  execFileSync(process.env.KICAD_CLI || 'kicad-cli', ['sch', 'erc', '--format', 'json', '--severity-all', '-o', out, rootSheet], { stdio: 'pipe' });
  return JSON.parse(fs.readFileSync(out, 'utf8')).sheets.flatMap((s) => s.violations.map((v) => `${v.severity} ${v.type}`)).sort();
}

const joined = (nets) => nets.filter((n) => n.length > 1).map((n) => [...n].sort().join(' ')).sort();

function write(name, files) {
  const folder = path.join(scratch, name);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(folder, file), text);
  return folder;
}

const nested = () => ({ 'nested.v': fs.readFileSync(path.join(here, 'fixtures/nested.v'), 'utf8') });

test('three module levels: KiCad reads the same connections as Yosys, and a module used twice is one file', async () => {
  const made = await digitalSheets({ sources: nested(), top: 'top', project: 'nested' });
  const folder = write('nested', made.files);
  assert.deepEqual(Object.keys(made.files).sort(), ['adder2.kicad_sch', 'full_adder.kicad_sch', 'nested.kicad_sch']);
  assert.equal(made.stats.find((s) => s.module === 'full_adder').uses, 4);
  assert.ok(made.expected.length > 20);
  assert.deepEqual(joined(netlist(path.join(folder, made.top)).nets), joined(made.expected));
});

test('a block with nothing inside says which line of which file it is', async () => {
  const made = await digitalSheets({ sources: nested(), top: 'top', project: 'nested' });
  assert.match(made.files['full_adder.kicad_sch'], /\(property "Rocket_Source" "nested\.v:3"/);
});

test('the chip: digital sheets hang under the block, and no other connection of the chip changes', async () => {
  const chip = path.join(repo, 'examples/chip');
  const files = Object.fromEntries(fs.readdirSync(chip).filter((f) => fs.statSync(path.join(chip, f)).isFile()).map((f) => [f, fs.readFileSync(path.join(chip, f), 'utf8')]));
  const source = path.join(repo, 'examples/chip/source');
  const sources = Object.fromEntries(['waveform_gen.v', 'sine_rom.v'].map((f) => [f, fs.readFileSync(path.join(source, f), 'utf8')]));
  const before = netlist(path.join(write('chip-before', files), 'waveform_generator.kicad_sch'));
  const made = await digitalSheets({ sources, top: 'waveform_gen', project: 'waveform_generator', parent: files['waveform_generator.kicad_sch'], block: 'digital' });
  assert.equal(made.top, 'digital.kicad_sch');
  const after = netlist(path.join(write('chip-after', { ...files, ...made.files }), 'waveform_generator.kicad_sch'));
  // The named blocks of the old hand-drawn sheet are gone; the generated symbols are not parts of the chip.
  const gone = before.parts.filter((ref) => !after.parts.includes(ref));
  assert.deepEqual(gone.sort(), ['U1', 'U2', 'U3', 'U4', 'U5', 'U6']);
  assert.deepEqual(after.parts.filter((ref) => !before.parts.includes(ref)), []);
  const without = (nets) => joined(nets.map((n) => n.filter((pin) => !gone.includes(pin.split('.')[0]))));
  assert.deepEqual(without(after.nets), without(before.nets));
  // and KiCad's simulation of the chip sees the same devices, without the old blocks
  const devices = (folder) => spice(path.join(scratch, folder, 'waveform_generator.kicad_sch')).filter((l) => !/^X?U[1-6]\b/.test(l));
  assert.deepEqual(devices('chip-after'), devices('chip-before'));
  // no "excluded from simulation" badge on the drawn symbols
  assert.doesNotMatch(made.files['digital.kicad_sch'], /\(exclude_from_sim yes\)/);
});

test('a project is drawn from its Verilog, redrawn only when the Verilog changes, and names the project file', async () => {
  const project = path.join(scratch, 'project');
  fs.rmSync(project, { recursive: true, force: true });
  fs.cpSync(path.join(repo, 'examples/chip'), project, { recursive: true });
  fs.cpSync(path.join(repo, 'examples/chip/source'), path.join(project, 'source'), { recursive: true });
  assert.deepEqual((await drawDigital(project)).sort(), ['digital.kicad_sch', 'sine_rom.kicad_sch']);
  assert.match(fs.readFileSync(path.join(project, 'digital.kicad_sch'), 'utf8'), /\(property "Rocket_Source" "source\/waveform_gen\.v:\d+"/);
  assert.deepEqual(await drawDigital(project), []);
  // KiCad's rule check of the chip says the same as before: no new warning about the drawn symbols
  assert.deepEqual(erc(path.join(project, 'waveform_generator.kicad_sch')), []);
  // the mark of the source is in a hidden field, not printed in the title block
  const drawn = fs.readFileSync(path.join(project, 'digital.kicad_sch'), 'utf8');
  assert.match(drawn, /\(property "Rocket_Stamp" "[0-9a-f]{12}"[^\n]*\(hide yes\)/);
  assert.doesNotMatch(drawn, /\(comment 2 /);
  const verilog = path.join(project, 'source/waveform_gen.v');
  fs.appendFileSync(verilog, '\n// a change\n');
  assert.ok((await drawDigital(project)).includes('digital.kicad_sch'));
});

test('a module named like a sheet of the analog half never writes over it', async () => {
  const project = path.join(scratch, 'clash');
  fs.rmSync(project, { recursive: true, force: true });
  fs.cpSync(path.join(repo, 'examples/chip'), project, { recursive: true });
  fs.cpSync(path.join(repo, 'examples/chip/source'), path.join(project, 'source'), { recursive: true });
  for (const name of ['waveform_gen.v', 'sine_rom.v']) {
    const file = path.join(project, 'source', name);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\bsine_rom\b/g, 'filter'));
  }
  const analog = fs.readFileSync(path.join(project, 'filter.kicad_sch'), 'utf8');
  await assert.rejects(drawDigital(project), /filter\.kicad_sch/);
  assert.equal(fs.readFileSync(path.join(project, 'filter.kicad_sch'), 'utf8'), analog);
});

/** A fresh copy of the example chip project, as `run` makes it. */
function chipProject(name) {
  const project = path.join(scratch, name);
  fs.rmSync(project, { recursive: true, force: true });
  fs.cpSync(path.join(repo, 'examples/chip'), project, { recursive: true });
  fs.cpSync(path.join(repo, 'examples/chip/source'), path.join(project, 'source'), { recursive: true });
  return project;
}
const touch = (project) => fs.appendFileSync(path.join(project, 'source/waveform_gen.v'), '\n// a change\n');
const copies = (project) => fs.readdirSync(project).filter((f) => /\.kept-[0-9a-f]{8}\./.test(f)).sort();

test('a sheet drawn by hand under a Verilog block is never lost: a copy is kept beside it, and said', async () => {
  const project = chipProject('hand');
  const hand = '(kicad_sch (version 20250114) (generator "eeschema")\n(text "my own drawing" (at 10 10 0)))\n';
  fs.writeFileSync(path.join(project, 'digital.kicad_sch'), hand);
  const said = [];
  await drawDigital(project, (note) => said.push(note));
  assert.equal(copies(project).length, 1);
  assert.equal(fs.readFileSync(path.join(project, copies(project)[0]), 'utf8'), hand);
  assert.match(said.join('\n'), new RegExp(`digital\\.kicad_sch.*${copies(project)[0].replaceAll('.', '\\.')}`));
});

test('edits made by hand in a drawn sheet are kept the same way when the Verilog changes', async () => {
  const project = chipProject('edited');
  const said = [];
  const say = (note) => said.push(note);
  await drawDigital(project, say);
  touch(project);
  await drawDigital(project, say);
  // the example's own sheet and our own untouched drawing are replaced without a word
  assert.deepEqual([copies(project), said], [[], []]);
  const sheet = path.join(project, 'sine_rom.kicad_sch');
  fs.writeFileSync(sheet, fs.readFileSync(sheet, 'utf8').replace('(dnp no)', '(dnp yes)'));
  const edited = fs.readFileSync(sheet, 'utf8');
  touch(project);
  await drawDigital(project, say);
  assert.equal(said.length, 1);
  assert.equal(fs.readFileSync(path.join(project, copies(project)[0]), 'utf8'), edited);
});

/** What the app's Save does to a drawn sheet nobody touched: its own defaults, and straight wires joined or split. */
function asSaved(text) {
  return text
    .replace('(generator "rocket-digital")', '(generator "ziroeda")')
    .replace(/\(dnp no\)/g, '(in_pos_files yes) (dnp no)')
    .replace(/\(diameter 0\)/g, '(diameter 0) (color 0 0 0 0)')
    .replace(/\(property "Reference"/g, '(property "Datasheet" "" (at 0 0 0))\n(property "Reference"')
    .replace(/\(wire\s+\(pts\s+\(xy ([\d.]+) ([\d.]+)\)\s+\(xy ([\d.]+) \2\)/,
      (_, x1, y, x2) => `(wire (pts (xy ${x1} ${y}) (xy ${(Number(x1) + Number(x2)) / 2} ${y})))\n(wire (pts (xy ${(Number(x1) + Number(x2)) / 2} ${y}) (xy ${x2} ${y})`)
    .replace(/\n\s*/g, '\n');
}

test('a Save that changes only how a drawn sheet is written keeps no copy; a change to what is drawn does', async () => {
  const project = chipProject('saved');
  const said = [];
  const say = (note) => said.push(note);
  await drawDigital(project, say);
  const sheets = ['digital.kicad_sch', 'sine_rom.kicad_sch'].map((name) => path.join(project, name));
  const save = () => {
    for (const sheet of sheets) fs.writeFileSync(sheet, asSaved(fs.readFileSync(sheet, 'utf8')));
  };
  for (let round = 0; round < 4; round++) {
    save();
    touch(project);
    await drawDigital(project, say);
  }
  assert.deepEqual([copies(project), said], [[], []]);
  const changes = {
    'a moved symbol': (t) => t.replace(/(\(lib_id "[^"]+"\)\s*\(at )([\d.]+)/, '$1 2.54'),
    'a new name': (t) => t.replaceAll('"add"', '"my adder"'),
    'a removed wire': (t) => t.replace(/\(wire\b.*?\(uuid "[^"]+"\)\s*\)/s, ''),
    'a note': (t) => t.replace(/\)\s*$/, '(text "mine" (at 10 10 0)))'),
  };
  for (const [what, change] of Object.entries(changes)) {
    const before = said.length;
    const was = fs.readFileSync(sheets[0], 'utf8');
    const edited = change(asSaved(was));
    assert.notEqual(edited, asSaved(was), `${what}: the test changed nothing`);
    fs.writeFileSync(sheets[0], edited);
    touch(project);
    await drawDigital(project, say);
    assert.equal(said.length, before + 1, `${what}: no copy was kept`);
  }
});

// SPDX-License-Identifier: GPL-3.0-or-later
// Draws a project's digital blocks from its Verilog: when the app starts, and again after a Verilog save.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { describe } from '../../code_editor/server.mjs';
import { blockOf, digitalSheets } from './sheets.mjs';

const MADE = /rocket-digital|Made from the Verilog/;
const VERSION = 6; // raise when the drawing changes, so that old sheets are drawn again
const RECORD = '.rocket-drawn.json'; // beside the sheets: {file: mark of what was last drawn into it}
const sha1 = (text) => createHash('sha1').update(text).digest('hex');

const ITEMS = new Set(['symbol', 'sheet', 'wire', 'bus', 'bus_entry', 'junction', 'no_connect', 'label', 'global_label',
  'hierarchical_label', 'directive_label', 'netclass_flag', 'text', 'text_box', 'table', 'polyline', 'rectangle', 'circle',
  'arc', 'bezier', 'image', 'rule_area', 'title_block']);
// What a Save adds by itself, and the identities, which are not drawn.
const ADDED = new Set(['uuid', 'instances', 'in_pos_files', 'show_name', 'do_not_autoplace', 'fields_autoplaced', 'body_style']);

/** Defaults a Save writes out: no colour of its own, "not left out of simulation", a symbol's bare pin numbers. */
const isDefault = (node) => (node[0] === 'color' && node.slice(1).every((part) => part === '0')) ||
  (node[0] === 'exclude_from_sim' && node[1] === 'no') ||
  (node[0] === 'pin' && typeof node[1] === 'string' && node[1].startsWith('"') && node.slice(2).every((part) => part[0] === 'uuid'));

/** A sheet file as nested lists, numbers in one spelling. */
function tree(text) {
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[()]|[^\s()"]+/g) ?? [];
  let i = 0;
  const read = () => {
    const token = tokens[i++];
    if (token !== '(') return token === undefined || token.startsWith('"') || Number.isNaN(Number(token)) ? token : String(Number(token));
    const list = [];
    while (i < tokens.length && tokens[i] !== ')') list.push(read());
    i++;
    return list;
  };
  return read();
}

/** An item as one string: without what a Save adds, and in an order that does not depend on the writer. */
function plain(item) {
  if (!Array.isArray(item)) return JSON.stringify(item);
  const kept = [];
  for (const child of item) {
    if (Array.isArray(child) && (ADDED.has(child[0]) || isDefault(child) || (child[0] === 'property' && (child[2] === '""' || child[1] === '"Intersheetrefs"')))) continue;
    kept.push(plain(child));
    // "hide" sits inside the effects in one layout and beside them in the other
    if (Array.isArray(child) && child[0] === 'effects')
      for (const part of child) if (Array.isArray(part) && part[0] === 'hide') kept.push(plain(part));
  }
  if (item[0] === 'effects') return `(${kept.filter((part) => !part.startsWith('("hide"')).join(' ')})`;
  return `(${(item[0] === 'pts' ? kept : kept.sort()).join(' ')})`;
}

/** Wires, with those that continue one another in a straight line counted as one, as a Save joins them. */
function runs(wires) {
  const lines = new Map();
  const other = [];
  for (const wire of wires) {
    const [a, b] = (wire.find((c) => c[0] === 'pts') ?? []).slice(1).map((xy) => [Number(xy[1]), Number(xy[2])]);
    const flat = a && b && a[1] === b[1];
    if (!a || !b || (!flat && a[0] !== b[0])) {
      other.push(plain(wire));
      continue;
    }
    const line = `${wire[0]} ${flat ? 'y' : 'x'} ${flat ? a[1] : a[0]}`;
    lines.set(line, [...(lines.get(line) ?? []), [a[flat ? 0 : 1], b[flat ? 0 : 1]].sort((x, y) => x - y)]);
  }
  for (const [line, spans] of lines) {
    let [from, to] = [undefined, undefined];
    for (const [start, stop] of spans.sort((x, y) => x[0] - y[0])) {
      if (from !== undefined && start <= to) to = Math.max(to, stop);
      else {
        if (from !== undefined) other.push(`${line} ${from} ${to}`);
        [from, to] = [start, stop];
      }
    }
    other.push(`${line} ${from} ${to}`);
  }
  return other;
}

/**
 * What a sheet shows: its items. The same however a program lays the file out, so that the editor's
 * Save of a sheet nobody touched is not taken for a person's work.
 */
function shown(text) {
  const root = tree(text);
  const items = (Array.isArray(root) ? root : []).filter((c) => Array.isArray(c) && ITEMS.has(c[0]));
  const wire = (c) => c[0] === 'wire' || c[0] === 'bus';
  return [...items.filter((c) => !wire(c)).map(plain), ...runs(items.filter(wire))].sort().join('\n');
}

/** A new job's sheet: says it is blank and holds nothing but its ports, so nobody's work. */
function blank(text) {
  if (!text.includes('Blank until the first build')) return false;
  const root = tree(text);
  return (Array.isArray(root) ? root : []).every((c) => !Array.isArray(c) || !ITEMS.has(c[0]) || c[0] === 'hierarchical_label' || c[0] === 'title_block');
}

/** The mark of a drawn file's content. */
const mark = (name, text) => sha1(name.endsWith('.kicad_sch') ? shown(text) : text);

/**
 * Writes drawn files. A file that does not show what was drawn into it last holds a person's work
 * (drawn by hand, or edited since), so a copy is kept beside it first, and `say` is told.
 */
function writeDrawn(folder, files, say) {
  const record = path.join(folder, RECORD);
  const drawn = fs.existsSync(record) ? JSON.parse(fs.readFileSync(record, 'utf8')) : {};
  for (const [name, text] of Object.entries(files)) {
    const full = path.join(folder, name);
    const was = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : text;
    // the whole text is also accepted: what a record made before the marks holds
    if (was !== text && !blank(was) && mark(name, was) !== drawn[name] && sha1(was) !== drawn[name]) {
      const end = path.extname(name);
      const copy = `${name.slice(0, -end.length)}.kept-${sha1(was).slice(0, 8)}${end}`;
      fs.writeFileSync(path.join(folder, copy), was);
      say(`${name} was drawn again from the Verilog. What you had in it is kept as ${copy}.`);
    }
    fs.writeFileSync(full, text);
    drawn[name] = mark(name, text);
    fs.writeFileSync(record, `${JSON.stringify(drawn, null, 2)}\n`);
  }
}

/** A sheet's file and every file under it. */
function under(folder, file, found = new Set()) {
  const full = path.join(folder, file);
  if (found.has(file) || !fs.existsSync(full)) return found;
  found.add(file);
  for (const [, child] of fs.readFileSync(full, 'utf8').matchAll(/\(property "Sheetfile" "([^"]*)"/g)) under(folder, child, found);
  return found;
}

/** The project's table of symbol libraries with the drawn one in it, so that KiCad's rule check knows it. */
function withLibrary(folder, { nick, file, text }, say) {
  const full = path.join(folder, file);
  if (fs.existsSync(full) && !MADE.test(fs.readFileSync(full, 'utf8'))) throw new Error(`${file} is not one of the drawn libraries: not written over`);
  writeDrawn(folder, { [file]: text }, say);
  const table = path.join(folder, 'sym-lib-table');
  const was = fs.existsSync(table) ? fs.readFileSync(table, 'utf8') : '(sym_lib_table\n  (version 7)\n)\n';
  if (was.includes(`(name "${nick}")`)) return;
  const row = `  (lib (name "${nick}")(type "KiCad")(uri "\${KIPRJMOD}/${file}")(options "")(descr "Symbols drawn from Verilog"))\n`;
  fs.writeFileSync(table, was.replace(/\)\s*$/, `${row})\n`));
}

/**
 * Draws every block of the top schematic that is a Verilog module; returns the files that changed.
 * `say` hears of every file of which a copy had to be kept.
 */
export async function drawDigital(project, say = (note) => console.warn(`rocket: ${note}`)) {
  const { top, blocks } = await describe(project);
  const changed = [];
  for (const b of blocks.filter((b) => b.level === 0 && b.module && /\.s?v$/.test(b.source))) {
    const parentFile = path.join(project, top);
    const parent = fs.readFileSync(parentFile, 'utf8');
    const folder = path.dirname(parentFile);
    const sourceFolder = path.dirname(path.join(project, b.source));
    const sources = Object.fromEntries(
      fs.readdirSync(sourceFolder).filter((f) => /\.s?v$/.test(f)).sort().map((f) => [f, fs.readFileSync(path.join(sourceFolder, f), 'utf8')]),
    );
    const host = blockOf(parent, b.name);
    const stamp = createHash('sha1').update(JSON.stringify([VERSION, sources, host])).digest('hex').slice(0, 12);
    const target = path.join(folder, host.file);
    if (fs.existsSync(target) && fs.readFileSync(target, 'utf8').includes(stamp)) continue;
    const made = await digitalSheets({
      sources, top: b.module, project: path.basename(top, '.kicad_sch'), parent, block: b.name,
      stamp, sourceRoot: `${path.relative(project, sourceFolder)}/`,
    });
    // only this block's own sheets may be written over: never a sheet drawn by hand elsewhere
    const own = under(folder, host.file);
    for (const name of Object.keys(made.files)) {
      const full = path.join(folder, name);
      if (!own.has(name) && fs.existsSync(full) && !MADE.test(fs.readFileSync(full, 'utf8')))
        throw new Error(`a Verilog module would be drawn over ${name}, which is another sheet of this schematic`);
    }
    withLibrary(folder, made.library, say);
    writeDrawn(folder, made.files, say);
    changed.push(...Object.keys(made.files));
  }
  return changed;
}

/** Draws at start, and on POST /digital/draw from the app's own page. */
export function digitalVitePlugin({ projectDir, hosts }) {
  const allowed = new Set(hosts);
  let last = Promise.resolve([]);
  const unsaid = []; // kept copies no page has heard of yet, also those made when the app started
  const say = (note) => {
    console.warn(`rocket: ${note}`);
    unsaid.push(note);
  };
  const draw = () => (last = last.catch(() => []).then(() => drawDigital(projectDir, say)));
  return {
    name: 'rocketeda-digital',
    async configureServer(server) {
      await draw().catch((error) => console.error(`rocket: digital sheets not drawn: ${error.message}`));
      server.middlewares.use('/digital/draw', (req, res) => {
        const answer = (code, body) => {
          res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(body));
        };
        const origin = req.headers.origin;
        if (req.method !== 'POST' || !allowed.has(req.headers.host) || (origin && !allowed.has(origin.replace(/^http:\/\//, ''))))
          return answer(403, { error: 'refused' });
        void draw().then(
          (changed) => answer(200, { changed, kept: unsaid.splice(0) }),
          (error) => answer(400, { error: error.message, kept: unsaid.splice(0) }),
        );
      });
    },
  };
}

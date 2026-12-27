// SPDX-License-Identifier: GPL-3.0-or-later
// Draws a project's digital blocks from its Verilog: when the app starts, and again after a Verilog save.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { describe } from '../../code_editor/server.mjs';
import { blockOf, digitalSheets } from './sheets.mjs';

const MADE = /rocket-digital|Made from the Verilog/;
const VERSION = 6; // raise when the drawing changes, so that old sheets are drawn again
const RECORD = '.rocket-drawn.json'; // beside the sheets: {file: sha1 of what was last drawn into it}
const sha1 = (text) => createHash('sha1').update(text).digest('hex');

/**
 * Writes drawn files. A file that is not exactly what was drawn into it last holds a person's work
 * (drawn by hand, or edited since), so a copy is kept beside it first, and `say` is told.
 */
function writeDrawn(folder, files, say) {
  const record = path.join(folder, RECORD);
  const drawn = fs.existsSync(record) ? JSON.parse(fs.readFileSync(record, 'utf8')) : {};
  for (const [name, text] of Object.entries(files)) {
    const full = path.join(folder, name);
    const was = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : text;
    if (was !== text && sha1(was) !== drawn[name]) {
      const end = path.extname(name);
      const copy = `${name.slice(0, -end.length)}.kept-${sha1(was).slice(0, 8)}${end}`;
      fs.writeFileSync(path.join(folder, copy), was);
      say(`${name} was drawn again from the Verilog. What you had in it is kept as ${copy}.`);
    }
    fs.writeFileSync(full, text);
    drawn[name] = sha1(text);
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

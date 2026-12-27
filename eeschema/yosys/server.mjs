// SPDX-License-Identifier: GPL-3.0-or-later
// Draws a project's digital blocks from its Verilog: when the app starts, and again after a Verilog save.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { describe } from '../../code_editor/server.mjs';
import { blockOf, digitalSheets } from './sheets.mjs';

const MADE = /rocket-digital|Made from the Verilog/;
const VERSION = 6; // raise when the drawing changes, so that old sheets are drawn again

/** A sheet's file and every file under it. */
function under(folder, file, found = new Set()) {
  const full = path.join(folder, file);
  if (found.has(file) || !fs.existsSync(full)) return found;
  found.add(file);
  for (const [, child] of fs.readFileSync(full, 'utf8').matchAll(/\(property "Sheetfile" "([^"]*)"/g)) under(folder, child, found);
  return found;
}

/** The project's table of symbol libraries with the drawn one in it, so that KiCad's rule check knows it. */
function withLibrary(folder, { nick, file, text }) {
  const full = path.join(folder, file);
  if (fs.existsSync(full) && !MADE.test(fs.readFileSync(full, 'utf8'))) throw new Error(`${file} is not one of the drawn libraries: not written over`);
  fs.writeFileSync(full, text);
  const table = path.join(folder, 'sym-lib-table');
  const was = fs.existsSync(table) ? fs.readFileSync(table, 'utf8') : '(sym_lib_table\n  (version 7)\n)\n';
  if (was.includes(`(name "${nick}")`)) return;
  const row = `  (lib (name "${nick}")(type "KiCad")(uri "\${KIPRJMOD}/${file}")(options "")(descr "Symbols drawn from Verilog"))\n`;
  fs.writeFileSync(table, was.replace(/\)\s*$/, `${row})\n`));
}

/** Draws every block of the top schematic that is a Verilog module; returns the files that changed. */
export async function drawDigital(project) {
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
    withLibrary(folder, made.library);
    for (const [name, text] of Object.entries(made.files)) {
      fs.writeFileSync(path.join(folder, name), text);
      changed.push(name);
    }
  }
  return changed;
}

/** Draws at start, and on POST /digital/draw from the app's own page. */
export function digitalVitePlugin({ projectDir, hosts }) {
  const allowed = new Set(hosts);
  let last = Promise.resolve([]);
  const draw = () => (last = last.catch(() => []).then(() => drawDigital(projectDir)));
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
          (changed) => answer(200, { changed }),
          (error) => answer(400, { error: error.message }),
        );
      });
    },
  };
}

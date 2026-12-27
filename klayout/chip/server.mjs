// SPDX-License-Identifier: MIT
// A chip project's layout on the app's server. The project says it is a chip in `rocket.json`
// ({"type":"chip","gds":"layout/x.gds"}). Before the project is read, its board file is made from the
// GDS; before a save is answered, what changed is written to the GDS (gds.py), so a check that follows
// sees it. A project without rocket.json is a board and nothing here touches it.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, 'gds.py');
const python = process.env.ROCKET_PYTHON || path.resolve(here, '../server/.venv/bin/python');

/** The project's type and, for a chip, its files. */
function project(top) {
  const folder = path.dirname(top);
  let told;
  try {
    told = JSON.parse(fs.readFileSync(path.join(folder, 'rocket.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { type: 'board' };
    throw new Error(`rocket.json: ${error.message}`);
  }
  if (told.type !== 'chip') return { type: 'board' };
  const gds = path.resolve(folder, String(told.gds));
  if (!gds.startsWith(folder + path.sep)) throw new Error('rocket.json: the GDS must be inside the project');
  return { type: 'chip', gds, board: top.replace(/\.kicad_sch$/, '.kicad_pcb') };
}

function sync(action, { gds, board }) {
  try {
    execFileSync(python, ['-B', script, action, gds, board], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (error) {
    throw new Error(String(error.stderr || error.message).trim().split('\n').at(-1));
  }
}

/** `starting` is the GDS a chip project that has none yet begins with. */
export function layoutVitePlugin({ designs, starting }) {
  return {
    name: 'rocket-layout',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url, 'http://local');
        const route = `${req.method} ${url.pathname}`;
        if (!['GET /api/layout', 'GET /api/project', 'POST /api/save'].includes(route)) return next();
        const answer = (code, body) => {
          res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(body));
        };
        const top = designs.get(url.searchParams.get('doc') || designs.keys().next().value);
        if (!top) return next(); // the file server says there is no such design
        let chip;
        try {
          chip = project(top);
          if (route === 'GET /api/layout') return answer(200, { type: chip.type, gds: chip.gds });
          if (chip.type !== 'chip') return next();
          if (!fs.existsSync(chip.gds) && starting && fs.existsSync(starting)) {
            fs.mkdirSync(path.dirname(chip.gds), { recursive: true });
            fs.copyFileSync(starting, chip.gds);
          }
          if (route === 'GET /api/project') {
            sync('open', chip);
            return next();
          }
        } catch (error) {
          return answer(500, { error: String(error.message ?? error) });
        }
        // a save: the file server writes the board first, and its answer waits for the GDS
        const writeHead = res.writeHead.bind(res);
        const end = res.end.bind(res);
        let head = [200];
        res.writeHead = (...given) => ((head = given), res);
        res.end = (body) => {
          if (head[0] === 200) {
            try {
              sync('save', chip);
            } catch (error) {
              head = [422, { 'Content-Type': 'application/json' }];
              body = JSON.stringify({ error: `saved, but not to the GDS: ${error.message}` });
            }
          }
          writeHead(...head);
          return end(body);
        };
        next();
      });
    },
  };
}

// SPDX-License-Identifier: MIT
// Serves ZIRO's own app on 127.0.0.1 over one KiCad project on disk, with RocketEDA's windows.
//   node server/serve.mjs --port 8270 --file path/to/top.kicad_sch [--file another/top.kicad_sch]
// The first design is the one the app opens, and the one the Code window and the chat work on.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { fileApi } from './files.mjs';
import { watchVitePlugin } from './watch.mjs';
import { layoutVitePlugin } from '../klayout/chip/server.mjs';
import { codeVitePlugin } from '../code_editor/server.mjs';
import { chatVitePlugin } from '../agent/chat/server.mjs';
import { digitalVitePlugin } from '../eeschema/yosys/server.mjs';
import { engineVitePlugin } from '../engine/bridge/server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const ziro = repo; // ZIRO's own tree is the root
const designer = path.join(ziro, 'designer');
const stop = (why) => {
  console.error(`rocket: ${why}`);
  process.exit(1);
};

const { values } = parseArgs({ options: { port: { type: 'string', default: '8270' }, file: { type: 'string', multiple: true } } });
const port = Number(values.port);
if (!values.file) stop('name the schematic: --file path/to/top.kicad_sch');
/** name (the file's name without .kicad_sch) -> top sheet */
const designs = new Map();
for (const file of values.file) {
  const given = path.resolve(file);
  if (!given.endsWith('.kicad_sch') || !fs.existsSync(given)) stop(`no such .kicad_sch file: ${given}`);
  const real = path.join(fs.realpathSync(path.dirname(given)), path.basename(given));
  const name = path.basename(real, '.kicad_sch');
  if (designs.has(name)) stop(`two designs are named ${name}`);
  designs.set(name, real);
}
const top = designs.values().next().value;
if (!fs.existsSync(path.join(designer, 'node_modules/vite'))) stop('Rocket is not set up: run ./setup');

process.env.VITE_SYMBOLS_URL = '/symbols';
process.env.VITE_FOOTPRINTS_URL = '/footprints';
process.env.VITE_AI_AGENT_URL = `http://127.0.0.1:${port}/agent`; // the chat pane's server is this one
process.chdir(designer); // its config reads the folder it is run from
const vite = await import(path.join(designer, 'node_modules/vite/dist/node/index.js'));
const server = await vite
  .createServer({
    configFile: path.join(designer, 'vite.config.ts'),
    root: designer,
    cacheDir: path.join(repo, `build/ziro-vite/${port}`),
    define: {
      __ROCKET_VIEW__: JSON.stringify(Number(process.env.ROCKET_VIEW_PORT) || 0), // KLayout's server (klayout/server/viewport.py)
      __ROCKET_LAYOUT__: JSON.stringify(`http://127.0.0.1:${process.env.ROCKET_LAYOUT_PORT || 8271}/`),
    },
    plugins: [
      // before fileApi: it wraps opening and saving of a chip project
      layoutVitePlugin({ designs, starting: process.env.ROCKET_CHIP_GDS || path.join(repo, 'examples/chip/layout/waveform_gen.gds') }),
      fileApi({ port, designs, ziro }),
      // the sims server answers only its own origin, so the plots read its numbers through this one
      {
        name: 'rocket-plot-data',
        configureServer: (s) =>
          void s.middlewares.use('/plot-data', (req, res) => {
            const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
            const origin = req.headers.origin?.replace(/^http:\/\//, '');
            if (req.method !== 'GET' || !hosts.includes(req.headers.host) || (origin && !hosts.includes(origin))) {
              res.statusCode = 403;
              return res.end('{}');
            }
            const tab = new URL(req.url, 'http://localhost').searchParams.get('tab') === 'board' ? 'board' : 'chip';
            fetch(`http://127.0.0.1:${process.env.ROCKET_SIMS_PORT || 8272}/data?tab=${tab}`)
              .then((r) => r.text())
              .then((body) => (res.setHeader('content-type', 'application/json'), res.end(body)))
              .catch(() => ((res.statusCode = 502), res.end('{}')));
          }),
      },
      // the Code window runs commands: only a page given this start's token may use it
      codeVitePlugin({
        projectDir: path.dirname(top),
        token: process.env.ROCKETEDA_TOKEN || randomBytes(24).toString('hex'),
        hosts: [`127.0.0.1:${port}`, `localhost:${port}`],
      }),
      chatVitePlugin({ port, hosts: [`127.0.0.1:${port}`] }),
      // the digital blocks' sheets, drawn from the Verilog
      digitalVitePlugin({ projectDir: path.dirname(top), hosts: [`127.0.0.1:${port}`, `localhost:${port}`] }),
      // rocket-engine's checks (ROCKET_ENGINE), on the files of the open projects and the chip's layout
      engineVitePlugin({
        hosts: [`127.0.0.1:${port}`, `localhost:${port}`],
        projectDir: path.dirname(top),
        roots: [...[...designs.values()].map((file) => path.dirname(file)), path.join(repo, 'klayout/server/work')].filter(fs.existsSync),
      }),
      // the open project's files: what changed on disk reaches every window
      watchVitePlugin({ projectDir: path.dirname(top), hosts: [`127.0.0.1:${port}`, `localhost:${port}`] }),
      // No file watching by Vite: thousands of watches, and a start dies (ENOSPC) on a machine that has none left.
      // Set here because Vite's merge of configs skips a null given to createServer.
      { name: 'rocket-no-watch', configResolved: (config) => void (config.server.watch = null) },
    ],
    resolve: {
      alias: { '@rocket': repo },
      // our sources lie outside ZIRO's folder: these still come from ZIRO's install
      dedupe: ['react', 'react-dom', '@ziroeda/eeschema', '@ziroeda/common', '@ziroeda/wx', '@ziroeda/bitmaps_png', '@ziroeda/include'],
    },
    server: {
      host: '127.0.0.1',
      port,
      strictPort: true,
      hmr: false,
      fs: { allow: [repo] },
      headers: {
        // Offline by the browser's own rule: nothing outside this machine is fetched.
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; " +
          "img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; " +
          "connect-src 'self' data: blob: http://127.0.0.1:* ws://127.0.0.1:*; frame-src 'self' http://127.0.0.1:*",
      },
    },
  })
  .catch((error) => stop(error.message));
await server.listen().catch((error) => stop(error.message));
console.log(`rocket: http://127.0.0.1:${port}/  (${top})`);

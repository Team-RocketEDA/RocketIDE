// SPDX-License-Identifier: MIT
// The Code window's local API: project files, Yosys ports, and a Python terminal. It runs commands,
// so every request needs the token made for this start, the right Host and, if sent, the right Origin.
import { execFile, spawn } from 'node:child_process';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { designView, netlist, place } from './design.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = /\.(v|sv|py)$/;
// netlist: a layout's place-and-route netlist repeats its modules, and is not a source anyone writes
const SKIP = new Set(['node_modules', '.git', 'build', '__pycache__', 'netlist']);
const LIMIT = 4 * 1024 * 1024;

function walk(folder, wanted, found = [], depth = 0) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory() && depth < 4 && !SKIP.has(entry.name)) walk(full, wanted, found, depth + 1);
    else if (entry.isFile() && wanted.test(entry.name)) found.push(full);
  }
  return found.sort();
}

/** A file of the project by its relative name; refuses anything outside it, links included. */
function inProject(project, name, wanted = SOURCE) {
  const full = path.resolve(project, String(name));
  if (!full.startsWith(project + path.sep) || !wanted.test(full) || !fs.existsSync(full) || fs.realpathSync(full) !== full)
    throw new Error(`not a source file of this project: ${name}`);
  return full;
}

/** Yosys reads the text (saved or not) and reports each module's ports, or its own error and line. */
export function readPorts(text, folder) {
  return new Promise((resolve) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-ports-'));
    const source = path.join(tmp, 'module.v');
    const json = path.join(tmp, 'module.json');
    fs.writeFileSync(source, text);
    const script = `read_verilog -sv -I"${folder}" ${source}; proc; write_json ${json}`;
    execFile(process.env.YOSYS || 'yosys', ['-q', '-p', script], { cwd: tmp, timeout: 20000 }, (error, stdout, stderr) => {
      try {
        if (error) {
          const all = `${stderr}\n${stdout}`;
          const at = all.match(/module\.v:(\d+):\s*ERROR:\s*(.*)/);
          const message = at?.[2] || all.match(/ERROR:\s*(.*)/)?.[1] || (error.code === 'ENOENT' ? 'Yosys is not installed' : error.message);
          return resolve({ ok: false, line: at ? Number(at[1]) : 1, message });
        }
        const modules = {};
        for (const [name, module] of Object.entries(JSON.parse(fs.readFileSync(json, 'utf8')).modules))
          modules[name] = Object.entries(module.ports).map(([port, p]) => ({ name: port, direction: p.direction, width: p.bits.length }));
        resolve({ ok: true, modules });
      } catch (e) {
        resolve({ ok: false, line: 1, message: String(e.message ?? e) });
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });
  });
}

// The bracketed expression that starts at `from`; brackets inside quoted text do not count.
function expression(text, from) {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return text.slice(from, i + 1);
  }
  return '';
}

const bare = (name) => name.replace(/\[.*\]$/, '');

/** `code-map.json` in the project: named blocks that are not sheets, each with a file and a text to find. */
function codeMap(project) {
  const map = {};
  for (const file of walk(project, /^code-map\.json$/)) {
    for (const [name, at] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) {
      const source = path.join(path.dirname(file), at.file);
      if (fs.existsSync(source)) map[name] = { source, find: at.find };
    }
  }
  return map;
}

function lineOf(file, test) {
  const at = fs.readFileSync(file, 'utf8').split('\n').findIndex(test);
  return at < 0 ? 0 : at + 1;
}

/** The file and line of a block, sheet or module by name; null when there is no source for it. */
export async function locate(project, name) {
  const found = (file, line) => ({ path: path.relative(project, file), line: line || 1 });
  const mapped = codeMap(project)[name];
  if (mapped) return found(mapped.source, lineOf(mapped.source, (line) => line.includes(mapped.find)));
  const block = (await describe(project)).blocks.find((b) => b.name === name && b.source);
  const wanted = (block?.module ?? name).replace(/[^\w]/g, '.');
  const declares = new RegExp(`^\\s*(module|def|class)\\s+${wanted}\\b`);
  for (const file of walk(project, SOURCE)) {
    const line = lineOf(file, (text) => declares.test(text));
    if (line) return found(file, line);
  }
  return block ? { path: block.source, line: 1 } : null;
}

/** The Design view of a module; `file`'s unsaved `text` takes the place of what is on disk. */
export async function design(project, module, file, text) {
  if (!/^[A-Za-z_]\w*$/.test(module)) throw new Error(`not a module name: ${module}`);
  const all = walk(project, /\.(v|sv)$/);
  const declares = new RegExp(`^\\s*module\\s+${module}\\b`, 'm');
  const home = (file && inProject(project, file, /\.(v|sv)$/)) || all.find((f) => declares.test(fs.readFileSync(f, 'utf8')));
  if (!home) throw new Error(`no source declares module ${module}`);
  // The module's own folder is one design: its sources are read together.
  const folder = path.dirname(home);
  const sources = {};
  for (const f of all.filter((f) => path.dirname(f) === folder)) {
    const content = f === home && typeof text === 'string' ? text : fs.readFileSync(f, 'utf8');
    sources[path.basename(f)] = content;
  }
  const read = await netlist(sources, module);
  if (!read.ok) return read;
  const view = await place(designView(read.json, module));
  const files = Object.fromEntries(Object.keys(sources).map((name) => [name, path.relative(project, path.join(folder, name))]));
  return { ok: true, view, files };
}

/** The project's top schematic, its sheets as blocks, and the source file that belongs to each. */
export async function describe(project) {
  const sheets = walk(project, /\.kicad_sch$/);
  const hasSheets = (f) => fs.readFileSync(f, 'utf8').includes('"Sheetfile"');
  const top = sheets.find((f) => fs.existsSync(f.replace(/sch$/, 'pro')) && hasSheets(f)) ?? sheets.find(hasSheets) ?? sheets[0] ?? null;
  const sources = walk(project, SOURCE);
  const modules = [];
  for (const file of sources.filter((f) => !f.endsWith('.py'))) {
    const read = await readPorts(fs.readFileSync(file, 'utf8'), path.dirname(file));
    if (read.ok) for (const [module, ports] of Object.entries(read.modules)) modules.push({ module, ports, file });
  }
  const map = codeMap(project);
  const blocks = [];
  const seen = new Set();
  const visit = (file, level) => {
    if (!file || seen.has(file) || !fs.existsSync(file)) return;
    seen.add(file);
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/\(sheet[\s\n]+\(at /g)) {
      const sheet = expression(text, match.index);
      const name = sheet.match(/\(property "Sheetname" "([^"]*)"/)?.[1];
      const child = sheet.match(/\(property "Sheetfile" "([^"]*)"/)?.[1];
      if (!name || !child) continue;
      const pins = [...sheet.matchAll(/\(pin "([^"]+)"/g)].map((m) => bare(m[1]));
      // Verilog: the module that has most of the block's pins as ports, more than half of them.
      let best = null;
      for (const candidate of modules) {
        const score = candidate.ports.filter((p) => pins.includes(p.name)).length;
        if (score * 2 > pins.length && score > (best?.score ?? 0)) best = { ...candidate, score };
      }
      const stem = child.replace(/\.kicad_sch$/, '').toLowerCase();
      const python = sources.find((s) => s.endsWith('.py') && path.basename(s).toLowerCase().split(/[_.]/).includes(stem));
      const source = best?.file ?? python ?? null;
      blocks.push({
        name,
        level,
        sheet: path.relative(project, path.join(path.dirname(file), child)),
        source: source && path.relative(project, source),
        module: best?.module ?? null,
        kind: best ? 'digital' : 'analog',
      });
      const inside = path.join(path.dirname(file), child);
      visit(inside, level + 1);
      // Named blocks drawn as symbols inside this sheet: the code map says which they are.
      const drawn = fs.existsSync(inside) ? fs.readFileSync(inside, 'utf8') : '';
      for (const [label, at] of Object.entries(map))
        if (drawn.includes(`"Value" "${label}"`))
          blocks.push({
            name: label,
            level: level + 1,
            sheet: path.relative(project, inside),
            source: path.relative(project, at.source),
            module: null,
            kind: 'digital',
          });
    }
  };
  visit(top, 0);
  return {
    name: path.basename(project),
    top: top && path.relative(project, top),
    blocks,
    sources: sources.map((f) => path.relative(project, f)),
  };
}

/**
 * Middleware for `/code/…`. `hosts` are the Host values it answers to; `token` must be in the
 * `x-code-token` header of every request.
 */
export function codeMiddleware({ projectDir, token, hosts }) {
  if (!token || token.length < 16) throw new Error('the code server needs a token of at least 16 characters');
  const project = fs.realpathSync(path.resolve(projectDir));
  const allowed = new Set(hosts);
  const terminals = new Map();
  const right = Buffer.from(token);
  process.once('exit', () => {
    for (const t of terminals.values()) t.kill();
  });

  return async (req, res, next) => {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/code/')) return next?.();
    const answer = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const origin = req.headers.origin;
    const sent = Buffer.from(String(req.headers['x-code-token'] ?? ''));
    if (!allowed.has(req.headers.host) || (origin && !allowed.has(origin.replace(/^http:\/\//, ''))))
      return answer(403, { error: 'refused: wrong host or origin' });
    if (sent.length !== right.length || !timingSafeEqual(sent, right)) return answer(403, { error: 'refused: wrong token' });

    let body = {};
    if (req.method === 'POST') {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > LIMIT) return answer(413, { error: 'too large' });
        chunks.push(chunk);
      }
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        return answer(400, { error: 'not JSON' });
      }
    }

    try {
      const route = `${req.method} ${url.pathname}`;
      if (route === 'GET /code/project') return answer(200, await describe(project));
      if (route === 'GET /code/locate') return answer(200, { at: await locate(project, String(url.searchParams.get('name'))) });
      if (route === 'GET /code/file') {
        const full = inProject(project, url.searchParams.get('path'));
        return answer(200, { text: fs.readFileSync(full, 'utf8') });
      }
      if (route === 'POST /code/file') {
        const full = inProject(project, body.path);
        if (typeof body.text !== 'string') throw new Error('no text');
        // Never over another program's change.
        if (fs.readFileSync(full, 'utf8') !== body.base) return answer(409, { error: 'the file changed on disk; reload it' });
        fs.writeFileSync(full, body.text);
        return answer(200, { saved: body.path });
      }
      if (route === 'POST /code/design') {
        const text = typeof body.text === 'string' ? body.text : undefined;
        return answer(200, await design(project, String(body.module), text === undefined ? undefined : body.path, text));
      }
      if (route === 'POST /code/ports') {
        const full = inProject(project, body.path, /\.(v|sv)$/);
        return answer(200, await readPorts(String(body.text), path.dirname(full)));
      }
      if (route === 'POST /code/terminal') {
        const { top } = await describe(project);
        const id = randomUUID();
        const size = [Number(body.cols) || 80, Number(body.rows) || 20].map(String);
        // The fourth pipe carries window sizes.
        const child = spawn('python3', [path.join(here, 'pty_bridge.py'), ...size, 'python3', '-i', path.join(here, 'console.py')], {
          cwd: project,
          env: { ...process.env, TERM: 'xterm-256color', ROCKETEDA_PROJECT: project, ROCKETEDA_TOP: top ? path.join(project, top) : '' },
          stdio: ['pipe', 'pipe', 'inherit', 'pipe'],
        });
        terminals.set(id, child);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'x-terminal-id': id });
        res.flushHeaders();
        child.stdout.pipe(res);
        // The terminal lives as long as the page reads it.
        res.on('close', () => {
          terminals.delete(id);
          child.kill();
        });
        return;
      }
      const child = terminals.get(body.id);
      if (route === 'POST /code/terminal/input' && child) {
        child.stdin.write(String(body.data));
        return answer(200, {});
      }
      if (route === 'POST /code/terminal/size' && child) {
        child.stdio[3].write(`${Number(body.cols) || 80} ${Number(body.rows) || 20}\n`);
        return answer(200, {});
      }
      return answer(404, { error: 'not found' });
    } catch (error) {
      return answer(400, { error: String(error.message ?? error) });
    }
  };
}

/** For a Vite server: the API, and a script that keeps `#codetoken=` before the app rewrites the address. */
export function codeVitePlugin(options) {
  const code = codeMiddleware(options);
  return {
    name: 'rocketeda-code',
    configureServer(server) {
      server.middlewares.use((req, res, next) => void code(req, res, next));
    },
    transformIndexHtml: () => [
      {
        tag: 'script',
        injectTo: 'head-prepend',
        children:
          "{const m=/[#&]codetoken=([^&]+)/.exec(location.hash);if(m){sessionStorage.setItem('codetoken',m[1]);history.replaceState(history.state,'',location.pathname+location.search)}}",
      },
    ],
  };
}

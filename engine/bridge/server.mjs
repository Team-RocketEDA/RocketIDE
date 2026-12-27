// POST /engine/run {op, target, options} -> {verdict, findings, log}; GET /engine/ready.
// Glue to the engine beside this bridge. The app shows the engine's verdict and never decides one.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const bridge = path.join(import.meta.dirname, 'engine.py');

export function engineVitePlugin({ hosts, projectDir, roots = [projectDir], root = process.env.ROCKET_ENGINE || path.resolve(import.meta.dirname, '..') }) {
  const python = root && path.join(root, '.venv/bin/python');
  const env = { ...process.env, ROCKET_ENGINE: root, PYTHONDONTWRITEBYTECODE: '1' };
  // no screen for the tools: netgen's own identity probe opens a window where there is one, and times out
  delete env.DISPLAY;
  delete env.WAYLAND_DISPLAY;
  const waiting = new Map();
  let child = null;
  let next = 0;
  let ready = null;

  const failed = (log) => ({ verdict: 'ERROR', findings: [], log });
  const missing = () =>
    !python || !fs.existsSync(python) ? 'rocket-engine is not set up: run engine/setup' : '';

  function start() {
    let stderr = '';
    child = spawn(python, [bridge], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stderr.on('data', (data) => (stderr = (stderr + data).slice(-4000)));
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const { id, ...result } = JSON.parse(line);
      waiting.get(id)?.(result);
      waiting.delete(id);
    });
    const gone = (error) => {
      child = null;
      for (const done of waiting.values()) done(failed(`rocket-engine stopped: ${error?.message ?? ''}\n${stderr}`));
      waiting.clear();
    };
    child.on('error', gone);
    child.on('exit', () => gone());
    child.stdin.on('error', () => {});
  }

  // a path of this project's, or nothing: the page must not point the engine at any file of the computer
  const inside = (file) => {
    const full = path.resolve(projectDir, String(file));
    const real = fs.existsSync(full) ? fs.realpathSync(full) : full;
    if (roots.some((folder) => real.startsWith(fs.realpathSync(folder) + path.sep))) return real;
    throw new Error(`not a file of this project: ${file}`);
  };

  // One file named: its folder is the design (as the drawing reads it); benches are tb_*.v there or in bench/.
  function design(file, withBench) {
    const list = (folder) =>
      fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => /\.s?v$/.test(name)).map((name) => path.join(folder, name)) : [];
    const folder = path.dirname(file);
    const isBench = (name) => path.basename(name).startsWith('tb_');
    const sources = list(folder).filter((name) => !isBench(name));
    if (!withBench) return sources;
    const benches = [...list(folder).filter(isBench), ...list(path.join(folder, 'bench'))];
    if (!benches.length) throw new Error('no testbench: add bench/tb_<module>.v beside the source');
    return [...sources, ...benches];
  }

  function run({ op, target, options = {} }) {
    if (missing()) return failed(missing());
    const request = { id: ++next, op, options: { ...options } };
    try {
      request.target = inside(target);
      if ((op === 'lint' || op === 'hdl_test') && !options.sources && /\.s?v$/.test(request.target))
        request.options.sources = design(request.target, op === 'hdl_test');
      for (const key of ['deck', 'schematic', 'setup']) if (options[key]) request.options[key] = inside(options[key]);
      if (options.sources) request.options.sources = options.sources.map(inside);
      for (const file of [request.target, ...(request.options.sources ?? [])].map(inside))
        if (!fs.existsSync(file)) throw new Error(`no such file: ${file}`);
    } catch (error) {
      return failed(error.message);
    }
    if (!child) start();
    return new Promise((done) => {
      waiting.set(request.id, done);
      child.stdin.write(`${JSON.stringify(request)}\n`);
    });
  }

  // what works here, asked of the engine once: it takes about half a minute, so never in a run's way
  const capabilities = () =>
    (ready ??= new Promise((done) => {
      if (missing()) return done({ ok: false, error: missing() });
      execFile(python, ['-m', 'rocket_engine', '--json', 'run', 'get_capabilities'],
        { cwd: root, env, maxBuffer: 32 << 20, timeout: 180000 }, (error, stdout, stderr) => {
          try {
            done(JSON.parse(stdout));
          } catch {
            done({ ok: false, error: `${error?.message ?? 'no answer'}\n${stderr.slice(-2000)}` });
          }
        });
    }));

  return {
    name: 'rocket-engine',
    configureServer(server) {
      server.httpServer?.on('close', () => child?.kill());
      process.once('exit', () => child?.kill());
      if (server.httpServer && !missing()) void capabilities(); // asked at start, so the page rarely waits
      server.middlewares.use((req, res, nextHandler) => {
        const url = new URL(req.url, 'http://local');
        if (!url.pathname.startsWith('/engine/')) return nextHandler();
        const answer = (code, body) => {
          res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(body));
        };
        if (!hosts.includes(req.headers.host)) return answer(403, { error: 'this engine answers only on 127.0.0.1' });
        if (req.method === 'GET' && url.pathname === '/engine/ready') return capabilities().then((body) => answer(200, body));
        if (req.method !== 'POST' || url.pathname !== '/engine/run') return answer(404, { error: 'not found' });
        // Another site's page can neither send this content type without asking first, nor this origin.
        const origin = req.headers.origin;
        if (req.headers['content-type'] !== 'application/json' || (origin && !hosts.includes(origin.replace('http://', ''))))
          return answer(403, { error: 'run refused: not from this page' });
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', async () => {
          try {
            answer(200, await run(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
          } catch (error) {
            answer(400, failed(String(error.message ?? error)));
          }
        });
      });
    },
    close: () => child?.kill(),
  };
}

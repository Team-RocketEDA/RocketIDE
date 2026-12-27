// SPDX-License-Identifier: MIT
// The one watcher of the open project folder: what changed there, whoever changed it, as one event
// per batch to every window (GET /watch, server/watch_page.js). It looks every 300 ms instead of
// asking the system to tell it: inotify watches run out on a busy computer (see serve.mjs).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SKIPPED = /^\.|^node_modules$|^build$|^__pycache__$|\.saving$|\.tmp$|\.lck$|~$/;

const versionOf = (bytes) => createHash('sha1').update(bytes).digest('hex').slice(0, 10);

function walk(folder, at, out) {
  let entries;
  try {
    entries = fs.readdirSync(path.join(folder, at), { withFileTypes: true });
  } catch {
    return out; // gone while we looked
  }
  for (const entry of entries) {
    if (SKIPPED.test(entry.name)) continue;
    const name = at ? `${at}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(folder, name, out);
    else if (entry.isFile()) out.push(name);
  }
  return out;
}

/** `tell` gets [{name, version}] for what changed; `version` is null for a file that is gone. */
export function watchFolder(folder, tell, { every = 300, settle = 100 } = {}) {
  const known = new Map(); // name -> { stamp, version }
  const look = () => {
    const changed = [];
    const there = new Set(walk(folder, '', []));
    for (const name of there) {
      let stamp;
      let version;
      try {
        const stat = fs.statSync(path.join(folder, name), { bigint: true });
        stamp = `${stat.mtimeNs}:${stat.size}:${stat.ino}`;
        const was = known.get(name);
        if (was?.stamp === stamp) continue;
        version = versionOf(fs.readFileSync(path.join(folder, name)));
      } catch {
        continue; // being replaced: the next look has it
      }
      if (known.get(name)?.version !== version) changed.push({ name, version });
      known.set(name, { stamp, version });
    }
    for (const name of [...known.keys()])
      if (!there.has(name)) {
        known.delete(name);
        changed.push({ name, version: null });
      }
    return changed;
  };
  look();
  let timer;
  let stopped = false;
  const next = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      const first = look();
      if (!first.length) return next();
      // wait for the rest of the same action, then say it all at once
      timer = setTimeout(() => {
        const all = new Map([...first, ...look()].map((f) => [f.name, f]));
        tell([...all.values()]);
        next();
      }, settle);
    }, every);
    timer.unref?.();
  };
  next();
  return {
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
    /** The app's own write of this file: not news to anyone. */
    seen(full, text) {
      const name = path.relative(folder, full).split(path.sep).join('/');
      if (name && !name.startsWith('..')) known.set(name, { stamp: '', version: versionOf(text) });
    },
  };
}

export function watchVitePlugin({ projectDir, hosts }) {
  const pages = new Set();
  const watcher = watchFolder(projectDir, (files) => {
    for (const res of pages) res.write(`data: ${JSON.stringify({ files })}\n\n`);
  });
  return {
    name: 'rocket-watch',
    configureServer(server) {
      server.middlewares.use('/watch', (req, res) => {
        const origin = req.headers.origin?.replace(/^http:\/\//, '');
        if (req.method !== 'GET' || !hosts.includes(req.headers.host) || (origin && !hosts.includes(origin))) {
          res.statusCode = 403;
          return res.end();
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        res.write(': open\n\n');
        pages.add(res);
        res.on('close', () => pages.delete(res));
      });
      server.httpServer?.on('close', watcher.stop);
    },
  };
}

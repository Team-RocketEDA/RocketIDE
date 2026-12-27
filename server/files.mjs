// SPDX-License-Identifier: MIT
// Reads and writes KiCad projects on disk for a page on 127.0.0.1. Used by serve.mjs.
import fs from 'node:fs';
import path from 'node:path';

/** The top sheet, every sheet file it reaches, its project file and its board; names relative to its folder. */
function project(top) {
  const folder = path.dirname(top);
  const files = new Map();
  const visit = (name) => {
    const full = path.resolve(folder, name);
    if (files.has(name) || !full.startsWith(folder + path.sep) || !fs.existsSync(full)) return;
    if (!fs.realpathSync(full).startsWith(folder + path.sep)) throw new Error(`refused: ${name} is a link out of the folder`);
    const text = fs.readFileSync(full, 'utf8');
    files.set(name, text);
    if (!name.endsWith('.kicad_sch')) return;
    for (const [, child] of text.matchAll(/\(property "Sheetfile" "([^"]+)"/g))
      visit(path.join(path.dirname(name), child));
    // the Simulator's model files: named by a symbol, or by a directive in the sheet's text; relative to the
    // project folder, and not followed further (the models are one flat file)
    for (const [, model] of text.matchAll(/(?:\(property "Sim\.Library" "|\.(?:include|lib)\s+\\")([^"\\]+)/g))
      visit(model);
    for (const [, params] of text.matchAll(/\(property "Sim\.Params" "((?:\\.|[^"\\])*)"/g)) {
      // Quoted SPICE parameters can contain spaces, including the model text itself.
      for (const [, library] of params.matchAll(/(?:^|\s)lib=(\S+)|\\?"(?:\\(?!")|[^"\\])*\\?"/g))
        if (library && !library.includes('\\') && !library.includes('"')) visit(library.replace(/^\$\{KIPRJMOD\}\//, ''));
    }
  };
  visit(path.basename(top));
  visit(path.basename(top).replace(/\.kicad_sch$/, '.kicad_pro'));
  visit(path.basename(top).replace(/\.kicad_sch$/, '.kicad_pcb'));
  // the Simulator's workbook (what it plots), named by the project file
  try {
    const workbook = JSON.parse(files.get(path.basename(top).replace(/\.kicad_sch$/, '.kicad_pro'))).schematic.ngspice.workbook_filename;
    if (typeof workbook === 'string' && workbook.endsWith('.wbk')) visit(workbook);
  } catch {
    // no project file, or one that names no workbook
  }
  return files;
}

// ZIRO leaves out the ERC severities it does not know. Those of the project file being replaced are put back.
function keepSeverities(was, text) {
  try {
    const old = JSON.parse(was).erc.rule_severities;
    const next = JSON.parse(text);
    const severities = ((next.erc ??= {}).rule_severities ??= {});
    const lost = Object.keys(old).filter((key) => !(key in severities));
    for (const key of lost) severities[key] = old[key];
    return lost.length ? `${JSON.stringify(next, null, 2)}\n` : text;
  } catch {
    return text; // nothing to keep, or not JSON: written as given
  }
}

// A sheet is known by its name and the uuid at its head together: two projects may have sheets with
// one name, and the demo's two top sheets share a uuid.
const sheetId = (name, text) => `${name} ${/\(uuid "?([0-9a-fA-F-]+)/.exec(text)?.[1]}`;
const sheetIds = (top) => new Set([...project(top)].map(([name, text]) => sheetId(name, text)));

// The open editor belongs to one project: a sheet, project file or board of another one is not written
// here, whatever the page says. `others` are the top sheets of the other projects served.
function refuseForeign(top, others, files) {
  const own = sheetIds(top);
  const theirs = others.map((other) => ({ folder: path.dirname(other), ids: sheetIds(other) }));
  for (const { name, text } of files) {
    const id = name.endsWith('.kicad_sch') && typeof text === 'string' ? sheetId(name, text) : undefined;
    const foreign = id
      ? !own.has(id) && theirs.some(({ ids }) => ids.has(id))
      : /\.kicad_(pro|pcb)$/.test(name) && !fs.existsSync(path.resolve(path.dirname(top), name)) && theirs.some(({ folder }) => fs.existsSync(path.resolve(folder, name)));
    if (foreign) throw new Error(`refused: ${name} belongs to another project`);
  }
}

// Only schematic, board, project and simulator workbook files inside the design's folder, and only over what the page was
// given: `base` is the text it loaded (none for a file it did not have). All are checked before any
// is written.
function save(top, files) {
  const folder = path.dirname(top);
  const changed = [];
  const written = {}; // what was written where it differs from what was sent
  const writes = files.map(({ name, text, base = null }) => {
    const full = path.resolve(folder, name);
    if (typeof text !== 'string' || !/\.(kicad_sch|kicad_pcb|kicad_pro|wbk)$/.test(full) || !full.startsWith(folder + path.sep))
      throw new Error(`refused to write ${name}`);
    const there = fs.existsSync(full);
    const parent = path.dirname(full);
    if ((there && fs.realpathSync(full) !== full) || (fs.existsSync(parent) && fs.realpathSync(parent) !== parent))
      throw new Error(`refused: ${name} is a link or lies behind one`);
    const now = there ? fs.readFileSync(full, 'utf8') : null;
    if (now !== base && now !== text) changed.push(name);
    const kept = full.endsWith('.kicad_pro') ? keepSeverities(now, text) : text;
    if (kept !== text) written[name] = kept;
    return [full, kept];
  });
  if (changed.length) {
    const what = changed.length > 2 ? `${changed.length} files` : changed.join(' and ');
    throw Object.assign(new Error(`${what} changed on disk since this page opened it`), { changed });
  }
  // Every file is written beside its place first, and only then moved in: a write that fails changes nothing.
  const staged = [];
  try {
    for (const [full, text] of writes) {
      fs.rmSync(`${full}.saving`, { force: true }); // a link left here is removed, not written through
      fs.writeFileSync(`${full}.saving`, text, { flag: 'wx' });
      staged.push(full);
    }
  } catch (error) {
    for (const full of staged) fs.rmSync(`${full}.saving`, { force: true });
    throw error;
  }
  for (const full of staged) fs.renameSync(`${full}.saving`, full);
  return written;
}

// The bracketed expression that starts at `from`. Brackets inside quoted text do not count.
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
  return null;
}

// To place a symbol ZIRO asks for a file holding it alone (and what it extends). Its bundled copy
// has whole libraries only, so cut that out of the library.
function oneSymbol(ziro, library, name) {
  const folder = path.join(ziro, 'designer/public/symbols');
  const file = path.join(folder, `${library}.kicad_sym`);
  if (path.dirname(file) !== folder || !fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  const wanted = [];
  for (let next = name; next && wanted.length < 8; ) {
    const at = text.indexOf(`\n\t(symbol "${next}"`);
    const found = at < 0 ? null : expression(text, at + 2);
    if (!found) return null;
    wanted.unshift(found);
    next = found.match(/\(extends "([^"]+)"\)/)?.[1];
  }
  return `${text.slice(0, text.indexOf('\n\t(symbol '))}\n\t${wanted.join('\n\t')}\n)\n`;
}

export function fileApi({ port, designs, ziro }) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  return {
  name: 'schematic-files',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const answer = (code, body) => {
        res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(body));
      };
      if (!hosts.has(req.headers.host)) return answer(403, { error: 'this editor answers only on 127.0.0.1' });
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname === '/licence') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(fs.readFileSync(path.join(ziro, 'LICENSE')));
      }
      const symbol = url.pathname.match(/^\/symbols\/([^/]+)\/([^/]+)\.kicad_sym$/);
      if (symbol) {
        let cut = null;
        try {
          cut = oneSymbol(ziro, decodeURIComponent(symbol[1]), decodeURIComponent(symbol[2]));
        } catch {
          // a name that is not valid URL text is a symbol we do not have
        }
        if (cut === null) return answer(404, { error: 'no such symbol in the bundled libraries' });
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(cut);
      }
      // a whole library is a file of ZIRO's, served as it is; one it lacks must not become the app's page
      const library = url.pathname.match(/^\/symbols\/([^/]+\.kicad_sym)$/);
      if (library && !fs.existsSync(path.join(ziro, 'designer/public/symbols', library[1])))
        return answer(404, { error: 'no such symbol library' });
      if (!url.pathname.startsWith('/api/')) return next();
      const name = url.searchParams.get('doc') || designs.keys().next().value;
      const top = designs.get(name);
      if (!top) return answer(404, { error: `no design named ${name}; there are: ${[...designs.keys()].join(', ')}` });
      if (req.method === 'GET' && url.pathname === '/api/project') {
        try {
          const files = [...project(top)].map(([name_, text]) => ({ name: name_, text }));
          return answer(200, { doc: name, root: path.basename(top), files, designs: [...designs.keys()] });
        } catch (error) {
          return answer(400, { error: String(error.message ?? error) });
        }
      }
      if (req.method !== 'POST' || url.pathname !== '/api/save') return answer(404, { error: 'not found' });
      // Another site's page can neither send this content type without asking first, nor this origin.
      const origin = req.headers.origin;
      if (req.headers['content-type'] !== 'application/json' || (origin && !hosts.has(origin.replace('http://', ''))))
        return answer(403, { error: 'save refused: not from this page' });
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          const { files } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          refuseForeign(top, [...designs.values()].filter((other) => other !== top), files);
          const written = save(top, files);
          answer(200, { saved: files.map((f) => f.name), written });
        } catch (error) {
          answer(error.changed ? 409 : 400, { error: String(error.message ?? error), changed: error.changed });
        }
      });
    });
  },
};
}

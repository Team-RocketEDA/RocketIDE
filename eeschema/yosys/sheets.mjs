// SPDX-License-Identifier: GPL-3.0-or-later
// A digital block as real KiCad sheets: what Yosys read from the Verilog, one .kicad_sch per module,
// placed by elkjs. The Verilog is the source; these files are made from it and not edited by hand.
import { createHash } from 'node:crypto';
import ELK from 'elkjs/lib/elk.bundled.js';

import { designView, netlist, ranges } from '../../code_editor/design.mjs';

const G = 1.27; // mm per grid step; every coordinate below is a whole number of steps
const mm = (n) => (n * G).toFixed(2);
const q = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const uid = (...key) => createHash('sha1').update(key.join('\u0000')).digest('hex').replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*/, '$1-$2-5$3-a$4-$5');
const font = (extra = '') => `(effects (font (size 1.27 1.27))${extra})`;
const BIG = 2.0; // mm: block names and port names, so that they read with the whole sheet on screen
const big = (extra = '') => `(effects (font (size ${BIG} ${BIG}))${extra})`;
const chars = (text) => Math.ceil((text.length * BIG) / 1.27); // grid steps a big name takes
const bare = (name) => name.replace(/\[.*\]$/, '');

/** The bracketed expression that starts at `from`; brackets inside quoted text do not count. */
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

/** Where a block of the parent schematic sits, its child file and its pins. */
export function blockOf(parent, block) {
  const root = parent.match(/\(uuid "([^"]+)"\)/)?.[1];
  for (const match of parent.matchAll(/\(sheet[\s\n]+\(at /g)) {
    const sheet = expression(parent, match.index);
    if (sheet.match(/\(property "Sheetname" "([^"]*)"/)?.[1] !== block) continue;
    // the sheet's own uuid comes before its pins' ones
    const uuid = sheet.slice(0, Math.max(0, sheet.indexOf('(pin "')) || sheet.length).match(/\(uuid "([^"]+)"\)/)?.[1];
    const file = sheet.match(/\(property "Sheetfile" "([^"]*)"/)?.[1];
    if (!root || !uuid || !file) break;
    return { path: `/${root}/${uuid}`, file, pins: [...sheet.matchAll(/\(pin "([^"]+)"/g)].map((m) => m[1]) };
  }
  throw new Error(`the schematic has no block named ${block}`);
}

/** Which of the block's pins stands for a port: the same name, else a pin the port's name begins with. */
function pinFor(port, pins) {
  return pins.find((p) => bare(p) === port) ?? pins.find((p) => port.startsWith(`${bare(p)}_`)) ?? null;
}

/** One module with one driver per net: cells, sheets, ports, and "bits" and constant symbols where needed. */
function model(json, name, boundary) {
  const module = json.modules[name];
  const view = designView(json, name);
  const nodes = view.blocks.map((b) => {
    const at = ranges(module.cells[b.id].attributes?.src)[0];
    return { id: b.id, kind: b.sub ? 'sheet' : 'cell', sub: b.sub, label: b.label.replace(/ \(line \d+\)/, ''), source: at ? `${at.file}:${at.start}` : '', pins: b.pins.map((p) => ({ ...p })) };
  });
  for (const [port, p] of Object.entries(module.ports)) {
    const pin = boundary ? pinFor(port, boundary) : null;
    const bus = pin?.match(/^(.*)\[(\d+)\.\.(\d+)\]$/);
    // A port the block shows as a bus is split into KiCad's members, so the parent's bus stays connected.
    const members = bus && p.direction === 'output' ? { name: bus[1], lo: Math.min(+bus[2], +bus[3]), count: p.bits.length } : null;
    nodes.push({ id: `port:${port}`, kind: 'port', label: pin ?? port, members, dir: p.direction, pins: [{ name: port, output: p.direction !== 'output', bits: p.bits }] });
  }
  const driverOf = new Map(); // bit -> [node, pin, index]
  for (const n of nodes) for (const pin of n.pins) if (pin.output) pin.bits.forEach((bit, i) => typeof bit === 'number' && driverOf.set(bit, [n, pin, i]));
  const nets = new Map(); // "node\0pin" -> { from, sinks: [] }
  const extra = new Map(); // bit vector -> the constant or bits symbol that makes it
  const connect = (from, pin, to, toPin) => {
    const key = `${from.id}\u0000${pin.name}`;
    if (!nets.has(key)) nets.set(key, { from: [from, pin], sinks: [] });
    nets.get(key).sinks.push([to, toPin]);
  };
  const feed = (node, pin) => {
    const bits = pin.bits;
    const first = driverOf.get(bits[0]);
    if (first && first[2] === 0 && first[1].bits.length === bits.length && first[1].bits.every((b, i) => b === bits[i])) return connect(first[0], first[1], node, pin);
    const id = JSON.stringify(bits);
    if (!extra.has(id)) {
      if (bits.every((b) => typeof b === 'string')) {
        const label = `${bits.length}'b${[...bits].reverse().join('')}`;
        extra.set(id, { id: `const:${id}`, kind: 'const', label, source: '', pins: [{ name: 'Y', shown: '', output: true, bits }] });
      } else {
        const parts = []; // runs of bits taken from one source
        bits.forEach((bit, i) => {
          const d = typeof bit === 'string' ? null : driverOf.get(bit);
          if (typeof bit === 'number' && !d) throw new Error(`${name}: ${node.label}.${pin.name} has an undriven bit`);
          const last = parts.at(-1);
          if (last && d && last.pin === d[1] && last.hi === d[2] - 1) last.hi = d[2];
          else if (last && !d && !last.pin) last.text = bit + last.text;
          else parts.push(d ? { node: d[0], pin: d[1], lo: d[2], hi: d[2], at: i } : { pin: null, text: bit, at: i });
        });
        const inputs = [];
        for (const part of parts) {
          if (!part.pin) continue;
          const whole = part.lo === 0 && part.hi === part.pin.bits.length - 1;
          const range = whole ? 'all' : part.lo === part.hi ? `[${part.lo}]` : `[${part.hi}:${part.lo}]`;
          inputs.push({ name: `${inputs.length + 1}: ${range}`, shown: range === 'all' ? '' : range, output: false, bits: part.pin.bits, source: [part.node, part.pin] });
        }
        const constants = parts.map((p) => (p.pin ? '' : `${p.text.length}'b${p.text}`)).filter(Boolean).join(' ');
        // one tap off one source names its range on the box; a join of several names each at its input
        const single = inputs.length === 1 && !constants;
        const label = single ? inputs[0].shown || 'join' : constants || 'join';
        if (single) inputs[0].shown = '';
        const made = { id: `bits:${id}`, kind: 'bits', label, source: '', pins: [...inputs, { name: 'Y', shown: '', output: true, bits }] };
        extra.set(id, made);
        for (const input of inputs) connect(input.source[0], input.source[1], made, input);
      }
      nodes.push(extra.get(id));
    }
    const made = extra.get(id);
    connect(made, made.pins.at(-1), node, pin);
  };
  for (const n of [...nodes]) if (n.kind !== 'const' && n.kind !== 'bits') for (const pin of n.pins) if (!pin.output) feed(n, pin);
  return { name, nodes, nets: [...nets.values()] };
}

const even = (n) => n + (n % 2);
const inputsOf = (n) => n.pins.filter((p) => !p.output);
const outputsOf = (n) => n.pins.filter((p) => p.output);
function sizes(node) {
  if (node.kind === 'port') {
    if (node.members) return { w: even(chars(node.label) + 20), h: 2 * node.members.count + 4, stub: 0 };
    return { w: even(chars(node.label) + 2), h: 2, stub: 0 };
  }
  const widest = (list) => Math.max(0, ...list.map((p) => (p.shown ?? p.name).length));
  const small = node.kind === 'bits' || node.kind === 'const';
  return {
    w: even(Math.max(small ? 4 : 8, small ? chars(node.label) : chars(node.label) + 2, widest(inputsOf(node)) + widest(outputsOf(node)) + (small ? 2 : 4))),
    h: 2 * Math.max(inputsOf(node).length, outputsOf(node).length) + 2,
    stub: node.kind === 'sheet' ? 0 : 2,
  };
}

const pid = (node, pin) => `${node.id}\u0001${pin.name}`;
async function layout(m) {
  const children = m.nodes.map((n) => {
    Object.assign(n, sizes(n));
    const width = n.w + 2 * n.stub;
    if (n.kind === 'port')
      return { id: n.id, width, height: n.h, ports: [{ id: pid(n, n.pins[0]), x: n.dir === 'output' ? 0 : width, y: n.members ? 2 : 1 }],
        layoutOptions: { 'elk.portConstraints': 'FIXED_POS', 'elk.layered.layering.layerConstraint': n.dir === 'output' ? 'LAST' : 'FIRST' } };
    const side = (list, x) => list.map((pin, i) => ({ id: pid(n, pin), x, y: 2 + 2 * i }));
    return { id: n.id, width, height: n.h, layoutOptions: { 'elk.portConstraints': 'FIXED_POS' }, ports: [...side(inputsOf(n), 0), ...side(outputsOf(n), width)] };
  });
  const edges = [];
  m.nets.forEach((net, i) => net.sinks.forEach(([node, pin], j) => edges.push({ id: `e${i}_${j}`, sources: [pid(...net.from)], targets: [pid(node, pin)] })));
  return new ELK().layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL', 'elk.layered.mergeEdges': 'true',
      // two steps or more between any two tracks, so that rounding to the grid can never put two nets on one line
      'elk.spacing.nodeNode': '6', 'elk.spacing.edgeNode': '3', 'elk.spacing.edgeEdge': '2',
      'elk.layered.spacing.nodeNodeBetweenLayers': '4', 'elk.layered.spacing.edgeNodeBetweenLayers': '2', 'elk.layered.spacing.edgeEdgeBetweenLayers': '2',
    },
    children,
    edges,
  });
}

/** Grid routes per net: rounded, ending on the pins, split where they touch, with junctions. */
function route(m, graph, origin) {
  const at = new Map(graph.children.map((c) => [c.id, { x: Math.round(c.x) + origin.x, y: Math.round(c.y) + origin.y, ports: c.ports }]));
  const pinAt = (node, pin) => {
    const c = at.get(node.id);
    const p = c.ports.find((x) => x.id === pid(node, pin));
    return { x: c.x + p.x, y: c.y + p.y };
  };
  const segments = m.nets.map(() => []);
  for (const e of graph.edges) {
    const [net, sink] = e.id.slice(1).split('_').map(Number);
    const a = pinAt(...m.nets[net].from);
    const b = pinAt(...m.nets[net].sinks[sink]);
    const points = [a, ...(e.sections[0].bendPoints ?? []).map((p) => ({ x: Math.round(p.x) + origin.x, y: Math.round(p.y) + origin.y })), b];
    if (points.length === 2 && a.y !== b.y) points.splice(1, 0, { x: Math.round((a.x + b.x) / 2), y: a.y }, { x: Math.round((a.x + b.x) / 2), y: b.y });
    if (points.length > 2) {
      points[1] = { ...points[1], y: a.y };
      points[points.length - 2] = { ...points[points.length - 2], y: b.y };
    }
    for (let i = 1; i < points.length; i++) {
      const [p, r] = [points[i - 1], points[i]];
      if (p.x !== r.x && p.y !== r.y) segments[net].push([p, { x: r.x, y: p.y }], [{ x: r.x, y: p.y }, r]);
      else if (p.x !== r.x || p.y !== r.y) segments[net].push([p, r]);
    }
  }
  const lines = [];
  const junctions = [];
  segments.forEach((list, net) => {
    const ends = list.flat();
    const units = new Set();
    for (const [p, r] of list) {
      const flat = p.y === r.y;
      const [lo, hi] = flat ? [p.x, r.x].sort((x, y) => x - y) : [p.y, r.y].sort((x, y) => x - y);
      const inside = ends.filter((e) => (flat ? e.y === p.y : e.x === p.x)).map((e) => (flat ? e.x : e.y)).filter((v) => v > lo && v < hi);
      const cuts = [...new Set([lo, hi, ...inside])].sort((x, y) => x - y);
      for (let i = 1; i < cuts.length; i++) units.add(flat ? `${cuts[i - 1]},${p.y},${cuts[i]},${p.y}` : `${p.x},${cuts[i - 1]},${p.x},${cuts[i]}`);
    }
    const degree = new Map();
    for (const unit of units) {
      const [x1, y1, x2, y2] = unit.split(',').map(Number);
      lines.push({ x1, y1, x2, y2, wide: m.nets[net].from[1].bits.length > 1 });
      for (const point of [`${x1},${y1}`, `${x2},${y2}`]) degree.set(point, (degree.get(point) ?? 0) + 1);
    }
    for (const [point, n] of degree) if (n > 2) junctions.push(point.split(',').map(Number));
  });
  return { at, lines, junctions, pinAt };
}

/** A symbol's library entry: a box with its inputs left and outputs right, never a part of the chip. */
// `board`: in a project of its own the netlist lists the symbols; under a block of a chip it must not.
function symbol(n, lib, board) {
  const pin = (p, i, x, angle, number) =>
    `(pin ${p.output ? 'output' : 'input'} line (at ${mm(x)} ${mm(-(2 + 2 * i))} ${angle}) (length ${mm(2)}) (name ${q(p.shown ?? p.name)} ${font()}) (number ${q(number)} ${font()}))`;
  const left = inputsOf(n);
  const pins = [...left.map((p, i) => pin(p, i, -2, 0, i + 1)), ...outputsOf(n).map((p, i) => pin(p, i, n.w + 2, 180, left.length + i + 1))];
  return `(symbol ${q(lib)} (pin_numbers (hide yes)) (exclude_from_sim no) (in_bom no) (on_board ${board})
    (property "Reference" "#Y" (at 0 0 0) ${font()}) (property "Value" ${q(n.label)} (at 0 0 0) ${font()})
    (symbol ${q(`${lib.split(':')[1]}_0_1`)} (rectangle (start 0 0) (end ${mm(n.w)} ${mm(-n.h)}) (stroke (width 0.254) (type default)) (fill (type ${n.kind === 'bits' || n.kind === 'const' ? 'none' : 'background'}))))
    (symbol ${q(`${lib.split(':')[1]}_1_1`)} ${pins.join(' ')}))`;
}

/**
 * `sources` is {file name: Verilog}. With `parent` (a schematic's text) and `block` (a sheet of it), the
 * top module's drawing is that block's child file and its symbols stay out of the chip's netlist.
 * Returns {files: {name: text}, top, expected: the nets as symbol pins, stats}.
 */
export async function digitalSheets({ sources, top, project, parent, block, stamp, sourceRoot = '' }) {
  const result = await netlist(sources, top);
  if (!result.ok) throw Object.assign(new Error(`${result.file ?? 'Verilog'}:${result.line}: ${result.message}`), { file: result.file, line: result.line });
  const { json } = result;
  const host = parent ? blockOf(parent, block) : null;
  const fileOf = (module) => (module === top ? (host?.file ?? `${project}.kicad_sch`) : `${module.replace(/[^\w.-]/g, '_')}.kicad_sch`);
  const prefix = host ? '#Y' : 'Y';
  const nick = block ? `rk_${block.replace(/\W/g, '_')}` : 'rk'; // the library of the drawn symbols
  const board = host ? 'no' : 'yes';

  const models = new Map(Object.keys(json.modules).map((name) => [name, model(json, name, name === top ? host?.pins : null)]));
  const rootUuid = uid('root', project);
  const paths = new Map(); // module -> the instance paths it is used at
  const refs = new Map(); // "module\0node\0path" -> reference
  const pages = new Map(); // "parent path\0node" -> page
  let ref = 0;
  let page = host ? 100 : 1;
  (function walk(name, at) {
    paths.set(name, [...(paths.get(name) ?? []), at]);
    for (const n of models.get(name).nodes) {
      if (['cell', 'bits', 'const'].includes(n.kind) || n.members) refs.set(`${name}\u0000${n.id}\u0000${at}`, `${prefix}${++ref}`);
      if (n.kind === 'sheet') {
        pages.set(`${at}\u0000${n.id}`, ++page);
        walk(n.sub, `${at}/${uid(name, 'sheet', n.id)}`);
      }
    }
  })(top, host?.path ?? `/${rootUuid}`);

  const files = {};
  const stats = [];
  const library = [];
  for (const [name, m] of models) {
    if (!paths.has(name)) continue;
    const graph = await layout(m);
    const { at, lines, junctions, pinAt } = route(m, graph, { x: 10, y: 12 });
    const libs = [];
    const items = [];
    let marked = !stamp;
    const mark = (x, y) => {
      if (marked) return '';
      marked = true;
      return `\n  (property "Rocket_Stamp" ${q(stamp)} (at ${mm(x)} ${mm(y)} 0) (effects (font (size 1.27 1.27)) (hide yes)))`;
    };
    const wire = (x1, y1, x2, y2, key, width = 0) =>
      items.push(`(wire (pts (xy ${mm(x1)} ${mm(y1)}) (xy ${mm(x2)} ${mm(y2)})) (stroke (width ${width}) (type default)) (uuid ${q(uid(name, 'wire', key))}))`);
    const place = (n, x, y, key) => {
      const lib = `${nick}:n${uid(name, key).slice(0, 8)}`;
      const entry = symbol(n, lib, board);
      libs.push(entry);
      library.push(entry.replace(`(symbol ${q(lib)}`, `(symbol ${q(lib.split(':')[1])}`));
      const used = paths.get(name).map((p) => `(path ${q(p)} (reference ${q(refs.get(`${name}\u0000${key}\u0000${p}`))}) (unit 1))`);
      const source = n.source ? `\n  (property "Rocket_Source" ${q(sourceRoot + n.source)} (at ${mm(x)} ${mm(y)} 0) (effects (font (size 1.27 1.27)) (hide yes)))` : '';
      items.push(`(symbol (lib_id ${q(lib)}) (at ${mm(x)} ${mm(y)} 0) (unit 1) (exclude_from_sim no) (in_bom no) (on_board ${board}) (dnp no) (uuid ${q(uid(name, 'symbol', key))})
  (property "Reference" ${q(refs.get(`${name}\u0000${key}\u0000${paths.get(name)[0]}`))} (at ${mm(x)} ${mm(y - 1)} 0) (effects (font (size 1.27 1.27)) (hide yes)))
  (property "Value" ${q(n.label)} (at ${mm(x + n.w / 2)} ${mm(y - 1)} 0) ${big()})${source}${mark(x, y)}
  (instances (project ${q(project)} ${used.join(' ')})))`);
    };
    const portLabel = (text, x, y, dir, key) => {
      const angle = dir === 'output' ? 0 : 180;
      const kind = name === top && !host ? 'global_label' : 'hierarchical_label';
      items.push(`(${kind} ${q(text)} (shape ${dir === 'output' ? 'output' : 'input'}) (at ${mm(x)} ${mm(y)} ${angle}) ${big(` (justify ${angle ? 'right' : 'left'})`)} (uuid ${q(uid(name, 'label', key))}))`);
    };
    for (const n of m.nodes) {
      const box = at.get(n.id);
      const x = box.x + n.stub;
      const y = box.y;
      if (n.kind === 'port' && n.members) {
        // the vector wire into a splitter; each bit leaves it, is named, and enters the bus
        const start = pinAt(n, n.pins[0]);
        const split = { label: `split ${n.members.name}`, w: 6, h: 2 * n.members.count + 2, source: '',
          pins: [{ name: 'in', output: false }, ...Array.from({ length: n.members.count }, (_, i) => ({ name: `${i}`, output: true }))] };
        const sx = start.x + 4;
        const sy = start.y - 2;
        wire(start.x, start.y, sx - 2, start.y, `${n.id}:in`, 0.6);
        place(split, sx, sy, n.id);
        const bus = sx + split.w + 2 + 6;
        for (let i = 0; i < n.members.count; i++) {
          const py = sy + 2 + 2 * i;
          const px = sx + split.w + 2;
          wire(px, py, bus - 2, py, `${n.id}:${i}`);
          items.push(`(label ${q(`${n.members.name}${n.members.lo + i}`)} (at ${mm(px)} ${mm(py)} 0) ${font(' (justify left bottom)')} (uuid ${q(uid(name, n.id, 'member', i))}))`);
          items.push(`(bus_entry (at ${mm(bus - 2)} ${mm(py)}) (size ${mm(2)} ${mm(2)}) (stroke (width 0) (type default)) (uuid ${q(uid(name, n.id, 'entry', i))}))`);
        }
        const segment = (x1, y1, x2, y2, key) => items.push(`(bus (pts (xy ${mm(x1)} ${mm(y1)}) (xy ${mm(x2)} ${mm(y2)})) (stroke (width 0) (type default)) (uuid ${q(uid(name, n.id, 'bus', key))}))`);
        for (let i = 1; i < n.members.count; i++) segment(bus, sy + 2 + 2 * i, bus, sy + 4 + 2 * i, i);
        segment(bus, sy + 4, bus + 4, sy + 4, 'out');
        portLabel(n.label, bus + 4, sy + 4, n.dir, n.id);
      } else if (n.kind === 'port') {
        const p = pinAt(n, n.pins[0]);
        portLabel(n.label, p.x, p.y, n.dir, n.id);
      } else if (n.kind === 'sheet') {
        const sheetPins = n.pins.map((pin) => {
          const p = pinAt(n, pin);
          return `(pin ${q(pin.name)} ${pin.output ? 'output' : 'input'} (at ${mm(p.x)} ${mm(p.y)} ${pin.output ? 0 : 180}) ${font(` (justify ${pin.output ? 'right' : 'left'})`)} (uuid ${q(uid(name, n.id, pin.name))}))`;
        });
        const used = paths.get(name).map((p) => `(path ${q(p)} (page ${q(pages.get(`${p}\u0000${n.id}`))}))`);
        items.push(`(sheet (at ${mm(x)} ${mm(y)}) (size ${mm(n.w)} ${mm(n.h)}) (exclude_from_sim no) (in_bom yes) (on_board yes) (dnp no) (stroke (width 0.1524) (type solid)) (fill (color 0 0 0 0.0000))
  (uuid ${q(uid(name, 'sheet', n.id))})
  (property "Sheetname" ${q(n.label)} (at ${mm(x)} ${mm(y - 1)} 0) ${big(' (justify left bottom)')})
  (property "Sheetfile" ${q(fileOf(n.sub))} (at ${mm(x)} ${mm(y + n.h + 1)} 0) ${font(' (justify left top)')})${mark(x, y)}
  ${sheetPins.join('\n  ')}
  (instances (project ${q(project)} ${used.join(' ')})))`);
      } else place(n, x, y, n.id);
    }
    for (const [i, l] of lines.entries()) wire(l.x1, l.y1, l.x2, l.y2, i, l.wide ? 0.6 : 0);
    for (const [i, [x, y]] of junctions.entries()) items.push(`(junction (at ${mm(x)} ${mm(y)}) (diameter 0) (uuid ${q(uid(name, 'junction', i))}))`);
    const rootPages = name === top && !host ? `\n(sheet_instances (path "/" (page "1")))` : '';
    const paper = `(paper "User" ${mm(Math.max(100, Math.ceil(graph.width) + 20))} ${mm(Math.max(60, Math.ceil(graph.height) + 42))})`;
    const title = stamp ? `\n(title_block (title ${q(name)}) (comment 1 "Made from the Verilog. Do not edit by hand.") ${marked ? '' : ` (comment 2 ${q(stamp)})`})` : '';
    files[fileOf(name)] = `(kicad_sch (version 20250114) (generator "rocket-digital") (generator_version "9.0")
(uuid ${q(name === top && !host ? rootUuid : uid('file', name))})
${paper}${title}
(lib_symbols ${libs.join('\n')})
${items.join('\n')}${rootPages})
`;
    stats.push({ module: name, symbols: libs.length, sheets: m.nodes.filter((n) => n.kind === 'sheet').length, nets: m.nets.length, wires: lines.length, width: Math.ceil(graph.width), height: Math.ceil(graph.height), uses: paths.get(name).length });
  }

  // Each net as the symbol pins it must join, per instance, straight from the model of Yosys's bits.
  const union = new Map();
  const find = (k) => {
    while (union.get(k) !== k) {
      union.set(k, union.get(union.get(k)));
      k = union.get(k);
    }
    return k;
  };
  const add = (k) => {
    if (!union.has(k)) union.set(k, k);
    return k;
  };
  const pinsOf = new Map();
  for (const [name, list] of paths)
    for (const where of list)
      for (const net of models.get(name).nets) {
        const end = ([n, pin]) => {
          if (n.kind === 'port') return add(`${where}|port|${n.pins[0].name}`);
          if (n.kind === 'sheet') return add(`${where}/${uid(name, 'sheet', n.id)}|port|${pin.name}`);
          const k = add(`${where}|${n.id}|${pin.name}`);
          pinsOf.set(k, `${refs.get(`${name}\u0000${n.id}\u0000${where}`)}.${[...inputsOf(n), ...outputsOf(n)].indexOf(pin) + 1}`);
          return k;
        };
        const first = end(net.from);
        for (const sink of net.sinks) {
          const other = end(sink);
          union.set(find(first), find(other));
        }
      }
  const groups = new Map();
  for (const [k, pin] of pinsOf) groups.set(find(k), [...(groups.get(find(k)) ?? []), pin]);
  const symbols = `(kicad_symbol_lib (version 20241209) (generator "rocket-digital") (generator_version "9.0")\n${library.join('\n')})\n`;
  return { files, library: { nick, file: `${nick}.kicad_sym`, text: symbols }, top: fileOf(top), expected: [...groups.values()].filter((g) => g.length > 1).map((g) => g.sort()), stats };
}

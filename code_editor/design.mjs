// SPDX-License-Identifier: GPL-3.0-or-later
// The Design view of one Verilog module: blocks, wires and code lines, all from Yosys's JSON netlist
// (F-84.30), placed by elkjs (GPL-3.0-or-later OR EPL-2.0, used here under the GPL).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ELK from 'elkjs/lib/elk.bundled.js';

/** Yosys over `{file name: text}`; the netlist, or its own error with file and line. */
export function netlist(sources, top) {
  return new Promise((resolve) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-design-'));
    for (const [name, text] of Object.entries(sources)) fs.writeFileSync(path.join(tmp, path.basename(name)), text);
    const files = Object.keys(sources).map((name) => `"${path.basename(name)}"`);
    const script = `read_verilog -sv ${files.join(' ')}; hierarchy -top ${top}; proc; opt; memory_collect; opt_clean; write_json n.json`;
    execFile(process.env.YOSYS || 'yosys', ['-q', '-p', script], { cwd: tmp, timeout: 20000 }, (error, stdout, stderr) => {
      try {
        if (error) {
          const all = `${stderr}\n${stdout}`;
          const at = all.match(/([^\s:]+):(\d+):\s*ERROR:\s*(.*)/);
          const message = at?.[3] || all.match(/ERROR:\s*(.*)/)?.[1] || (error.code === 'ENOENT' ? 'Yosys is not installed' : error.message);
          return resolve({ ok: false, file: at?.[1] ?? null, line: at ? Number(at[2]) : 1, message });
        }
        resolve({ ok: true, json: JSON.parse(fs.readFileSync(path.join(tmp, 'n.json'), 'utf8')) });
      } catch (e) {
        resolve({ ok: false, file: null, line: 1, message: String(e.message ?? e) });
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });
  });
}

/** `src` of the netlist: "a.v:3.1-5.2|a.v:9.4-9.9", smallest range first. */
export function ranges(src) {
  return String(src ?? '')
    .split('|')
    .map((part) => part.match(/^(.*):(\d+)\.\d+-(\d+)\.\d+$/))
    .filter(Boolean)
    .map((m) => ({ file: path.basename(m[1]), start: Number(m[2]), end: Number(m[3]) }))
    .sort((a, b) => a.end - a.start - (b.end - b.start) || a.start - b.start);
}

const KINDS = [
  [/^\$((a|s|al)?dff(e|sr|sre|ce)?|a?dlatch(sr)?)$/, 'register'],
  [/^\$mem/, 'memory'],
  [/^\$(mux|pmux)$/, 'mux'],
  [/^\$add$/, 'add'],
  [/^\$sub$/, 'subtract'],
  [/^\$mul$/, 'multiply'],
  [/^\$(eq|ne|lt|le|gt|ge|eqx|nex)$/, 'compare'],
  [/^\$logic_not$/, 'is zero'],
  [/^\$not$/, 'not'],
  [/^\$(and|logic_and|reduce_and)$/, 'and'],
  [/^\$(or|logic_or|reduce_or|reduce_bool)$/, 'or'],
  [/^\$(xor|xnor|reduce_xor|reduce_xnor)$/, 'xor'],
  [/^\$(shl|shr|sshl|sshr|shift|shiftx)$/, 'shift'],
];
export const kindOf = (type) => KINDS.find(([test]) => test.test(type))?.[1] ?? type.replace(/^\$/, '');

const numbered = (bits) => bits.filter((b) => typeof b === 'number');

/** The public signal these bits are: not a port first, then the shortest name, then alphabetical. */
function signalOf(module, bits) {
  const out = new Set(numbered(bits));
  if (!out.size) return null;
  const named = Object.entries(module.netnames).filter(([, n]) => !n.hide_name);
  const same = named.filter(([, n]) => n.bits.length === bits.length && n.bits.every((b, i) => b === bits[i]));
  const touching = named.filter(([, n]) => numbered(n.bits).some((b) => out.has(b)));
  const names = (same.length ? same : touching).map(([name]) => name);
  const port = (name) => (name in module.ports ? 1 : 0);
  return names.sort((a, b) => port(a) - port(b) || a.length - b.length || a.localeCompare(b))[0] ?? null;
}

/** Blocks, ports and wires of one module, straight from the netlist. */
export function designView(json, name) {
  const module = json.modules[name];
  if (!module) throw new Error(`Yosys has no module ${name}`);
  const taken = new Map();
  const unique = (label) => {
    const n = (taken.get(label) ?? 0) + 1;
    taken.set(label, n);
    return n === 1 ? label : `${label} ${n}`;
  };
  const counts = new Map();
  const blocks = Object.entries(module.cells).map(([id, cell]) => {
    const pins = Object.entries(cell.connections)
      .filter(([, bits]) => bits.length)
      .map(([pin, bits]) => ({ name: pin, output: cell.port_directions?.[pin] === 'output', bits }));
    const lines = ranges(cell.attributes?.src);
    const sub = cell.type in json.modules ? cell.type : null;
    const kind = kindOf(cell.type);
    const signal = signalOf(module, pins.filter((p) => p.output).flatMap((p) => p.bits));
    let label;
    if (sub) label = id.startsWith('$') ? sub : id;
    else if (kind === 'register' && signal) label = `${signal}_reg`;
    else if (signal) label = `${kind} ${signal}`;
    else if (lines.length) label = `${kind} (line ${lines[0].start})`;
    else {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
      label = `${kind} ${counts.get(kind)}`;
    }
    // A sub-block holding more than one block is one to go down into; else its code opens.
    const inside = sub ? Object.keys(json.modules[sub].cells).length : 0;
    // Where "what feeds it" stops: a register, or a sub-block that has one inside.
    const stops = kind === 'register' || (sub !== null && Object.values(json.modules[sub].cells).some((c) => kindOf(c.type) === 'register'));
    return { id, label: unique(label), type: cell.type, sub, goesDown: inside > 1, stops, pins, lines };
  });
  const ports = Object.entries(module.ports).map(([port, p]) => ({ name: port, output: p.direction === 'output', bits: p.bits }));

  const drivers = new Map(); // bit -> [node, pin]
  for (const p of ports) if (!p.output) for (const bit of numbered(p.bits)) drivers.set(bit, [`port:${p.name}`, 'o']);
  for (const b of blocks) for (const pin of b.pins) if (pin.output) for (const bit of numbered(pin.bits)) drivers.set(bit, [b.id, pin.name]);
  const wires = new Map();
  const sink = (node, pin, bits) => {
    for (const bit of numbered(bits)) {
      const from = drivers.get(bit);
      if (!from) continue;
      const key = JSON.stringify([...from, node, pin]);
      if (!wires.has(key)) wires.set(key, { from: { node: from[0], pin: from[1] }, to: { node, pin }, bits: [] });
      wires.get(key).bits.push(bit);
    }
  };
  for (const b of blocks) for (const pin of b.pins) if (!pin.output) sink(b.id, pin.name, pin.bits);
  for (const p of ports) if (p.output) sink(`port:${p.name}`, 'i', p.bits);
  return {
    module: name,
    blocks,
    ports: ports.map((p) => ({ name: p.name, output: p.output, bits: p.bits.length })),
    wires: [...wires.values()].map((w, i) => ({ id: `w${i}`, ...w, signal: signalOf(module, w.bits) })),
  };
}

const CHAR = 6.2; // px per character at the drawing's 11 px font
const elk = new ELK();

/** Adds x, y, width, height to blocks and ports, and a polyline to every wire. */
export async function place(view) {
  const pinId = (node, pin) => `${node}\u0001${pin}`;
  const port = (node, pin, side) => ({ id: pinId(node, pin), width: 1, height: 1, layoutOptions: { 'elk.port.side': side } });
  const children = [
    ...view.blocks.map((b) => {
      const inputs = b.pins.filter((p) => !p.output);
      const outputs = b.pins.filter((p) => p.output);
      const widest = (list) => Math.max(0, ...list.map((p) => p.name.length));
      return {
        id: b.id,
        width: Math.max(b.label.length * CHAR + 6, (widest(inputs) + widest(outputs)) * CHAR + 16),
        height: 22 + Math.max(inputs.length, outputs.length) * 15,
        // Ports run clockwise, so the west side counts from the bottom up.
        ports: [...outputs.map((p) => port(b.id, p.name, 'EAST')), ...[...inputs].reverse().map((p) => port(b.id, p.name, 'WEST'))],
        layoutOptions: { 'elk.portConstraints': 'FIXED_ORDER' },
      };
    }),
    ...view.ports.map((p) => ({
      id: `port:${p.name}`,
      width: (p.name.length + (p.bits > 1 ? 6 : 0)) * CHAR + 14,
      height: 18,
      ports: [port(`port:${p.name}`, p.output ? 'i' : 'o', p.output ? 'WEST' : 'EAST')],
      layoutOptions: { 'elk.portConstraints': 'FIXED_SIDE', 'elk.layered.layering.layerConstraint': p.output ? 'LAST' : 'FIRST' },
    })),
  ];
  const graph = await elk.layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.edgeRouting': 'ORTHOGONAL',
      // Tight across, so that the drawing fits a window beside the schematic with its text full size.
      'elk.spacing.nodeNode': '18',
      'elk.spacing.edgeNode': '6',
      'elk.spacing.edgeEdge': '5',
      'elk.layered.spacing.nodeNodeBetweenLayers': '14',
      'elk.layered.spacing.edgeNodeBetweenLayers': '6',
      'elk.layered.spacing.edgeEdgeBetweenLayers': '4',
    },
    children,
    edges: view.wires.map((w) => ({ id: w.id, sources: [pinId(w.from.node, w.from.pin)], targets: [pinId(w.to.node, w.to.pin)] })),
  });
  const at = new Map(graph.children.map((c) => [c.id, c]));
  const box = (id) => {
    const c = at.get(id);
    return { x: c.x, y: c.y, width: c.width, height: c.height };
  };
  const pinAt = (id, pin) => {
    const c = at.get(id);
    const found = c.ports.find((p) => p.id === pinId(id, pin));
    return { x: c.x + found.x, y: c.y + found.y };
  };
  const routes = new Map(graph.edges.map((e) => [e.id, e.sections.flatMap((s) => [s.startPoint, ...(s.bendPoints ?? []), s.endPoint])]));
  return {
    ...view,
    width: graph.width,
    height: graph.height,
    blocks: view.blocks.map((b) => ({ ...b, ...box(b.id), pins: b.pins.map((p) => ({ name: p.name, output: p.output, ...pinAt(b.id, p.name) })) })),
    ports: view.ports.map((p) => ({ ...p, ...box(`port:${p.name}`) })),
    wires: view.wires.map(({ bits, ...w }) => ({ ...w, width: bits.length, points: routes.get(w.id) })),
  };
}

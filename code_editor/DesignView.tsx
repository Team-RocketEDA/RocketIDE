// SPDX-License-Identifier: GPL-3.0-or-later
// The Design view's drawing: what design.mjs read from Yosys and placed. It only draws and reports clicks.
export type Lines = { file: string; start: number; end: number };
type Point = { x: number; y: number };
export type DesignBlock = {
  id: string; label: string; type: string; sub: string | null; goesDown: boolean; stops: boolean; lines: Lines[];
  x: number; y: number; width: number; height: number; pins: ({ name: string; output: boolean } & Point)[];
};
export type Design = {
  module: string; width: number; height: number; blocks: DesignBlock[];
  ports: { name: string; output: boolean; bits: number; width: number; x: number; y: number; height: number }[];
  wires: { id: string; from: { node: string }; to: { node: string }; signal: string | null; width: number; points: Point[] }[];
};

const LIT = 'var(--amber)';

export default function DesignView({ design, lit, taken, zoom, onPick, onOpen }: {
  design: Design;
  lit: ReadonlySet<string>;
  /** The wires of a cone; without it, every wire that touches a lit block. */
  taken: ReadonlySet<string> | null;
  zoom: number;
  onPick: (id: string | null) => void;
  onOpen: (block: DesignBlock) => void;
}): JSX.Element {
  return (
    <svg
      width={(design.width + 16) * zoom}
      height={(design.height + 16) * zoom}
      viewBox={`-8 -8 ${design.width + 16} ${design.height + 16}`}
      style={{ display: 'block', margin: '0 auto', font: '11px system-ui, sans-serif', userSelect: 'none' }}
      onClick={() => onPick(null)}
    >
      {design.wires.map((w) => {
        const on = taken ? taken.has(w.id) : lit.has(w.from.node) || lit.has(w.to.node);
        return (
          <polyline key={w.id} data-wire={w.id} data-lit={on || undefined} points={w.points.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke={on ? LIT : 'var(--muted)'} strokeWidth={(w.width > 1 ? 2.4 : 1) + (on ? 0.8 : 0)}>
            <title>{w.signal ?? 'unnamed'}{w.width > 1 ? ` (${w.width} bits)` : ''}</title>
          </polyline>
        );
      })}
      {design.ports.map((p) => (
        <g key={p.name}>
          <rect x={p.x} y={p.y} width={p.width} height={p.height} rx={8} fill="var(--raised)" stroke={lit.has(`port:${p.name}`) ? LIT : 'var(--muted)'} strokeWidth={lit.has(`port:${p.name}`) ? 2.6 : 1} />
          <text x={p.x + 7} y={p.y + 13} fill="var(--text)">{p.name}{p.bits > 1 ? ` [${p.bits - 1}:0]` : ''}</text>
        </g>
      ))}
      {design.blocks.map((b) => (
        <g
          key={b.id}
          data-block={b.label}
          data-lit={lit.has(b.id) || undefined}
          style={{ cursor: 'pointer' }}
          onClick={(e) => {
            e.stopPropagation();
            onPick(b.id);
          }}
          onDoubleClick={() => onOpen(b)}
        >
          <rect x={b.x} y={b.y} width={b.width} height={b.height} fill="var(--raised)" stroke={lit.has(b.id) ? LIT : 'var(--text-soft)'} strokeWidth={lit.has(b.id) ? 2.6 : 1} />
          <text x={b.x + b.width / 2} y={b.y - 3} fill={lit.has(b.id) ? LIT : 'var(--text)'} textAnchor="middle">{b.label}</text>
          {b.pins.map((p) => (
            <text key={p.name} x={p.output ? b.x + b.width - 4 : b.x + 4} y={p.y + 3.5} fill="var(--text-soft)" textAnchor={p.output ? 'end' : 'start'}>{p.name}</text>
          ))}
        </g>
      ))}
    </svg>
  );
}

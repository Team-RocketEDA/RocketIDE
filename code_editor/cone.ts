// SPDX-License-Identifier: GPL-3.0-or-later
// "What feeds it" and "What it drives": a walk along the Design view's wires, as in Vivado.

type Netlist = {
  blocks: readonly { id: string; stops: boolean }[];
  wires: readonly { id: string; from: { node: string }; to: { node: string } }[];
};

/**
 * Everything upstream (`feeds`) or downstream (`drives`) of a block. A register (or a sub-block that
 * holds one) is reached but not walked through. Returns the nodes, ports included, and the wires taken.
 */
export function cone(view: Netlist, start: string, way: 'feeds' | 'drives'): { nodes: Set<string>; wires: Set<string> } {
  const [here, there] = way === 'feeds' ? (['to', 'from'] as const) : (['from', 'to'] as const);
  const stops = new Set(view.blocks.filter((b) => b.stops).map((b) => b.id));
  const nodes = new Set([start]);
  const wires = new Set<string>();
  const todo = [start];
  for (let node = todo.pop(); node !== undefined; node = todo.pop()) {
    for (const wire of view.wires) {
      if (wire[here].node !== node) continue;
      wires.add(wire.id);
      const next = wire[there].node;
      if (nodes.has(next)) continue;
      nodes.add(next);
      if (!stops.has(next)) todo.push(next);
    }
  }
  return { nodes, wires };
}

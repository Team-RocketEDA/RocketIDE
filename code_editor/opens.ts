// SPDX-License-Identifier: GPL-3.0-or-later
// What a double-click on a named thing of the schematic does. A sheet holds blocks or parts, so it goes
// down, unless it is a Verilog module, which has its Design view. Code opens for a single part only.

export type Opens = 'design' | 'source' | 'ziro';

export function opens(name: string, sheet: boolean, designs: ReadonlyMap<string, string>, named: ReadonlySet<string>): Opens {
  if (designs.has(name)) return 'design';
  return !sheet && named.has(name) ? 'source' : 'ziro';
}

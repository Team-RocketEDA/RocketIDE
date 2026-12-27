// SPDX-License-Identifier: GPL-3.0-or-later
// The one place that knows about project types (docs/IDE-SHELL.md): what each type loads.

export type ProjectType = 'board' | 'chip';

export interface LayoutProfile {
  openLayout: string; // the switch button's words
  gridNm?: number; // the grid a layout opens with
  /** Home tiles this type of project does not have. */
  noTiles: string[];
  /** Actions of the PCB editor's toolbars that this type does not have. */
  hidden: RegExp;
}

export const FEATURES: Record<ProjectType, LayoutProfile> = {
  board: { openLayout: 'Open PCB', noTiles: ['iclayout'], hidden: /(?!)/ },
  chip: {
    openLayout: 'Open IC Layout',
    gridNm: 5, // sky130's manufacturing grid
    noTiles: ['pcb', 'footprints', 'gerber'],
    hidden: /footprint|3d|diffpair|tune|zone|ruleArea|table|barcode|drillOrigin|gerber|pcba|orderPcb|teardrop|microvia|blindVia/i,
  },
};

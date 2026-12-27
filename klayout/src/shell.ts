// SPDX-License-Identifier: GPL-3.0-or-later
// What the PCB editor asks when KLayout draws its drawing area: every chip project, no flag.
// ZIRO's own file imports only this (pcbnew/pcb_edit_frame_ui.tsx). The project's type and GDS are
// the shell's (klayout/chip/chip.ts); the port of the viewport server comes with the page.
import { chip } from '../chip/chip.js';

declare const __ROCKET_VIEW__: number;

/** Asked once by each PCB editor, after the shell has told it which project it shows. No port gives
    an empty address, and the drawing area then says the server is not running. */
export const klayoutFor = () =>
  chip.on ? { url: __ROCKET_VIEW__ ? `ws://127.0.0.1:${__ROCKET_VIEW__}/ws` : '', gds: chip.gds } : null;

/** KiCad's right strip, keeping the tools KLayout has; move and partial edit are KLayout's own. */
export const KLAYOUT_RIGHT_BAR = [
  { id: 'selectSetRect', icon: 'selectSetRect', title: 'Select item(s)' },
  { id: 'moveTool', icon: 'moveTool', title: 'Move (M)' },
  { id: 'editPoints', icon: 'editPoints', title: 'Partial edit: drag edges and corners' },
  'sep' as const,
  { id: 'drawLine', icon: 'drawLine', title: 'Draw wire (path)' },
  { id: 'drawRectangle', icon: 'drawRectangle', title: 'Draw rectangle' },
  { id: 'drawPolygon', icon: 'drawPolygon', title: 'Draw polygon' },
  'sep' as const,
  { id: 'deleteTool', icon: 'deleteTool', title: 'Delete selected' },
  { id: 'measureTool', icon: 'measureTool', title: 'Ruler' },
];

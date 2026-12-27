// SPDX-License-Identifier: GPL-3.0-or-later
// What the PCB editor asks when KLayout draws its drawing area. ZIRO's own file imports only this
// (pcbnew/pcb_edit_frame_ui.tsx). The project's type and GDS are the shell's (klayout/chip/chip.ts);
// ?klayout=<port> says a viewport server runs, and without it KiCad's own canvas draws.
import { chip } from '../chip/chip.js';

// The app rewrites the address before this module loads: ask for the one the page was opened with.
const opened = performance.getEntriesByType('navigation')[0]?.name ?? window.location.href;
const port = Number(new URL(opened).searchParams.get('klayout'));

/** Asked once by each PCB editor, after the shell has told it which project it shows. */
export const klayoutFor = () => (chip.on && port ? { url: `ws://127.0.0.1:${port}/ws`, gds: chip.gds } : null);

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

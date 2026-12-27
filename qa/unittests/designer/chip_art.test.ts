// SPDX-License-Identifier: GPL-3.0-or-later
/** RocketEDA: nothing on a chip project's pages wears a board's artwork or offers its commands. */
import { BITMAP } from '@ziroeda/common/bitmap_store_actions.js';
import { chipMenus, chipToolbar } from '@ziroeda/designer/src/rocket/chip_art.js';
import { SCH_DEFAULT_TOOLBARS } from '@ziroeda/eeschema/toolbars_sch_editor.js';
import { IC_LEFT, IC_RIGHT, IC_TOP } from '../../../iclayout/toolbars_ic.js';
import { describe, expect, it } from 'vitest';

/** Bitmaps that show a board, pads, tracks, copper or a footprint. */
const BOARD_ART = /pcb|footprint|module|pad|zone|track|via|copper|cvpcb|gerb/i;

const iconsOf = (entries: unknown[]): string[] =>
  entries.flatMap((entry) => {
    const e = entry as { icon?: string; actions?: { icon: string }[] };
    return [...(e.icon ? [e.icon] : []), ...(e.actions ?? []).map((a) => a.icon)];
  });

describe('a chip project shows no board artwork', () => {
  it('on the IC Layout toolbars and the schematic toolbar', () => {
    const icons = iconsOf([
      ...IC_TOP,
      ...IC_LEFT,
      ...IC_RIGHT,
      ...chipToolbar(SCH_DEFAULT_TOOLBARS.TOP_MAIN),
    ]);
    const files = icons.map((icon) => BITMAP[icon] ?? icon);
    expect(files.length).toBeGreaterThan(30);
    expect(files.filter((file) => BOARD_ART.test(file))).toEqual([]);
    expect(files).toContain('ic_layout');
  });

  it('in the menus: no board command, and the switch opens the IC layout', () => {
    const [menu] = chipMenus([
      {
        label: 'Tools',
        items: [
          { label: 'Update PCB from Schematic...', icon: 'updatePcbFromSch' },
          { label: 'Switch to PCB Editor', icon: 'pcb' },
          { label: 'Update Schematic from PCB...' },
          { label: 'Assign Footprints...', icon: 'assignFp' },
          { label: 'Annotate Schematic...', icon: 'annotate' },
        ],
      },
    ]);
    expect(menu!.items.map((item) => item.label)).toEqual([
      'Open IC Layout',
      'Annotate Schematic...',
    ]);
  });
});

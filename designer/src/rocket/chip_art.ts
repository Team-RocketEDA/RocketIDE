// SPDX-License-Identifier: GPL-3.0-or-later
// A chip project has no board: its schematic offers no footprint or PCB command, and the button
// that changes editor opens the IC layout and wears its icon.
import type { ToolEntry } from '@ziroeda/common/tool/action_toolbar.js';
import type { Menu, MenuItem } from '@ziroeda/wx/menu.js';
import { FEATURES } from './features.js';

const BOARD_ONLY = /footprint|assignFp|updatePcbFromSch|updateSchFromPcb|from PCB/i;
const SWITCH = FEATURES.chip.openLayout;

export function chipToolbar(entries: ToolEntry[]): ToolEntry[] {
  return entries.flatMap((entry): ToolEntry[] => {
    if (typeof entry === 'string' || !('id' in entry)) return [entry];
    if (BOARD_ONLY.test(entry.id)) return [];
    // its own id, so that the board editor's tooltip does not come with it
    return [
      entry.id === 'showPcbNew'
        ? { id: 'showIcLayout', icon: 'showIcLayout', title: SWITCH }
        : entry,
    ];
  });
}

function chipItems(items: MenuItem[]): MenuItem[] {
  return items.flatMap((item) => {
    if (item.sep || !item.label) return [item];
    if (BOARD_ONLY.test(`${item.label} ${item.icon ?? ''}`)) return [];
    if (item.label.includes('PCB Editor'))
      return [{ ...item, label: SWITCH, icon: 'showIcLayout' }];
    return [
      {
        ...item,
        ...(item.items ? { items: chipItems(item.items) } : {}),
        ...(item.submenu ? { submenu: chipItems(item.submenu) } : {}),
      },
    ];
  });
}

export const chipMenus = (menus: Menu[]): Menu[] =>
  menus.map((menu) => ({ ...menu, items: chipItems(menu.items) }));

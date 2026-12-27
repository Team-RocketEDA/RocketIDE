// SPDX-License-Identifier: GPL-3.0-or-later
// The IC layout editor's menus: the toolbars' commands, by name. Nothing for boards.
import type { Menu } from '@ziroeda/wx/menu.js';
import { _ } from '@ziroeda/wx/translation.js';

export function buildIcMenus(action: (id: string) => void, help: Menu): Menu[] {
  const row = (label: string, id: string, shortcut?: string) => ({
    label: _(label),
    action: () => action(id),
    ...(shortcut ? { shortcut } : {}),
  });
  const sep = { sep: true } as const;
  return [
    { label: _('File'), items: [row('Save', 'save', 'Ctrl+S'), row('Reload from disk', 'refresh'), sep, row('Close', 'close')] },
    {
      label: _('Edit'),
      items: [row('Undo', 'undo'), row('Redo', 'redo'), sep, row('Rotate', 'rotate'), row('Mirror', 'mirror'), row('Delete', 'delete', 'Del')],
    },
    {
      label: _('View'),
      items: [row('Zoom in', 'zoomIn'), row('Zoom out', 'zoomOut'), row('Zoom to fit', 'zoomFit', 'Home'), row('Zoom to selection', 'zoomSelection'), sep, row('Layers and Cells panels', 'panels')],
    },
    {
      label: _('Draw'),
      items: [row('Box', 'box'), row('Wire', 'wire'), row('Polygon', 'polygon'), row('Label', 'label'), row('Place cell', 'placeCell'), sep, row('Ruler', 'ruler')],
    },
    { label: _('Verify'), items: [row('DRC', 'runDRC'), row('LVS', 'lvs')] },
    { label: _('Preferences'), items: [row('Preferences...', 'preferences')] },
    help,
  ];
}

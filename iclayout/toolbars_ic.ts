// SPDX-License-Identifier: GPL-3.0-or-later
// The IC layout editor's toolbars. A button's id is the command it sends: KLayout's
// (klayout/src/Viewport.tsx ACTIONS) or one the frame answers itself. `icon` is KiCad's art.
import type { ToolEntry } from '@ziroeda/common/tool/action_toolbar.js';

const sep = 'sep' as const;
const tool = (id: string, icon: string, title: string, toggle = false): ToolEntry => ({
  id,
  icon,
  title,
  ...(toggle ? { toggle } : {}),
});

export const IC_TOP: ToolEntry[] = [
  tool('save', 'save', 'Save'),
  sep,
  tool('undo', 'undo', 'Undo'),
  tool('redo', 'redo', 'Redo'),
  sep,
  tool('refresh', 'zoomRedraw', 'Reload the layout from disk'),
  tool('zoomIn', 'zoomIn', 'Zoom in'),
  tool('zoomOut', 'zoomOut', 'Zoom out'),
  tool('zoomFit', 'zoomFit', 'Zoom to fit'),
  tool('zoomSelection', 'zoomTool', 'Zoom to selection'),
  sep,
  tool('rotate', 'rotateCCW', 'Rotate the selection'),
  tool('mirror', 'mirrorH', 'Mirror the selection'),
  sep,
  tool('runDRC', 'runDRC', 'Design rules check (DRC)'),
  tool('lvs', 'updatePcbFromSch', 'Layout versus schematic (LVS)'),
  sep,
  tool('showEeschema', 'showEeschema', 'Open the schematic'),
];

export const IC_LEFT: ToolEntry[] = [
  tool('filled', 'zoneDisplayFilled', 'Filled shapes (off: outlines)', true),
  tool('labels', 'placeText', 'Show labels', true),
  tool('cellContents', 'padDisplayMode', 'Show cell contents (off: outlines)', true),
  sep,
  tool('panels', 'showLayersManager', 'Layers and Cells panels', true),
];

export const IC_RIGHT: ToolEntry[] = [
  tool('select', 'selectSetRect', 'Select (Esc)'),
  tool('move', 'moveTool', 'Move (M)'),
  tool('stretch', 'editPoints', 'Stretch edges'),
  sep,
  tool('box', 'drawRectangle', 'Box'),
  tool('wire', 'drawLine', 'Wire'),
  tool('polygon', 'drawPolygon', 'Polygon'),
  tool('label', 'placeText', 'Label'),
  sep,
  tool('placeCell', 'placeFootprint', 'Place the cell picked in the Cells panel'),
  sep,
  tool('delete', 'deleteTool', 'Delete the selection (Del)'),
  tool('ruler', 'measureTool', 'Ruler'),
];

/** KLayout's mode, as the right toolbar's button that shows it. */
export const MODE_BUTTON: Record<string, string> = {
  select: 'select',
  move: 'move',
  partial: 'stretch',
  box: 'box',
  path: 'wire',
  polygon: 'polygon',
  text: 'label',
  instance: 'placeCell',
  ruler: 'ruler',
};

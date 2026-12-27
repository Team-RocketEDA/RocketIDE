// SPDX-License-Identifier: GPL-3.0-or-later
// The right dock: the process's layers and the layout's cells, as KLayout reports them.
import type { ViewportApi, ViewportState } from '@rocket/klayout/src/Viewport.js';

const flat = (cells: ViewportState['cells'], seen = new Set<string>()): string[] => {
  for (const cell of cells) {
    seen.add(cell.name);
    flat(cell.children, seen);
  }
  return [...seen];
};

export function IcPanels({ state, api, width }: { state: ViewportState | null; api: () => ViewportApi | null; width: number }) {
  return (
    <div className="ze-rightdock" style={{ width }}>
      <div className="ze-panel grow" style={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div className="ze-panel-header">Layers</div>
        <div style={{ overflow: 'auto', flex: 1 }} data-testid="ic-layers">
          {state?.layers.map((layer) => (
            <div key={layer.name} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '1px 6px', background: layer.active ? '#4a2b26' : undefined }}>
              <input type="checkbox" checked={layer.visible} title="Show this layer" onChange={() => api()?.setLayer(layer.name, { visible: !layer.visible })} />
              <img alt="" src={layer.swatch} style={{ width: 24, height: 12, flex: 'none', background: layer.colour }} />
              <span style={{ cursor: 'default', flex: 1 }} onClick={() => api()?.command('activeLayer', layer.name)}>
                {layer.name} {layer.layer}/{layer.datatype}
              </span>
            </div>
          ))}
        </div>
      </div>
      <div className="ze-panel grow" style={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div className="ze-panel-header">
          Cells <button type="button" title="Back to the cell this one was entered from" onClick={() => api()?.command('up')}>Up</button>
        </div>
        <div style={{ overflow: 'auto', flex: 1 }} data-testid="ic-cells">
          {flat(state?.cells ?? []).map((name) => (
            <div
              key={name}
              title="Click: the cell to place. Double-click: go into it."
              style={{ padding: '1px 6px', cursor: 'default', background: name === state?.cell ? '#4a2b26' : undefined }}
              onClick={() => api()?.command('cellName', name)}
              onDoubleClick={() => api()?.command('goCell', name)}
            >
              {name}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

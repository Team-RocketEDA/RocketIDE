// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { DialogShim } from '@ziroeda/common/dialog_shim.js';
import { compareLayout, type LvsAnswer } from './lvs.js';

interface Props {
  gds: string;
  unsaved: boolean;
  onClose: () => void;
  onStatus: (status: string) => void;
}

export function LvsDialog({ gds, unsaved, onClose, onStatus }: Props) {
  // layout/<cell>.gds comes with the netlist its place and route wrote; both can be changed
  const stem = gds.split('/').at(-1)!.replace(/\.[^.]+$/, '');
  const [schematic, setSchematic] = useState(`netlist/${stem}.pnl.v`);
  const [cell, setCell] = useState(stem);
  const [answer, setAnswer] = useState<LvsAnswer>();
  const [running, setRunning] = useState(false);
  const close = () => { if (!running) onClose(); };

  async function run() {
    setAnswer(undefined);
    setRunning(true);
    onStatus('Running');
    const result = await compareLayout(gds, schematic.trim(), cell.trim(), unsaved);
    setAnswer(result);
    onStatus(result.verdict);
    setRunning(false);
  }

  return (
    <DialogShim title="Compare Layout with Schematic" onClose={close} className="ze-message-dialog">
      <div className="ze-modal-body ze-message-body">
        <p>Layout: {gds.split('/').at(-1)}</p>
        <p><label>Reference netlist <input type="text" value={schematic} disabled={running}
          placeholder="source/circuit.spice" onChange={(event) => setSchematic(event.target.value)} /></label></p>
        <p><label>Layout cell (optional) <input type="text" value={cell} disabled={running}
          onChange={(event) => setCell(event.target.value)} /></label></p>
        {unsaved && <p>Save the layout before running LVS.</p>}
        <p role="status">{running ? 'Running LVS…' : answer?.verdict}</p>
        {answer && answer.findings.length > 0 && (
          <ul>{answer.findings.map((finding, index) => (
            <li key={index}>{finding.message || finding.rule}</li>
          ))}</ul>
        )}
        {answer?.log && (answer.verdict === 'ERROR'
          ? <pre style={{ whiteSpace: 'pre-wrap' }}>{answer.log}</pre>
          : <details><summary>Engine log</summary><pre style={{ whiteSpace: 'pre-wrap' }}>{answer.log}</pre></details>)}
      </div>
      <div className="ze-modal-footer">
        <button type="button" disabled={running} onClick={close}>Close</button>
        <button type="button" className="primary" disabled={running || unsaved || !schematic.trim()}
          onClick={() => void run()}>Run LVS</button>
      </div>
    </DialogShim>
  );
}

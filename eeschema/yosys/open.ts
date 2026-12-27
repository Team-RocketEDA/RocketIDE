// SPDX-License-Identifier: GPL-3.0-or-later
// The digital sheets in the app: a block with nothing inside opens its Verilog at its line (eeschema/tools/sch_selection_tool.ts),
// and after a Verilog save the sheets are drawn again and a reload is offered.
import { DisplayInfoMessage, IsOK } from '@ziroeda/common/confirm.js';

import { openRocketWindow } from '../../designer/src/rocket/windows.js';

/** `source` is a symbol's Rocket_Source field: "source/file.v:12". */
(globalThis as { __rocketedaOpenSource?: (source: string) => void }).__rocketedaOpenSource = (source) => {
  const at = source.match(/^(.+):(\d+)$/);
  if (at) openRocketWindow({ kind: 'code', beside: 'schematic', detail: { path: at[1], line: Number(at[2]) } });
};

const send = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const answer = await send(input, init);
  const save = input === '/code/file' && init?.method === 'POST' && answer.ok && typeof init.body === 'string' && /"path":"[^"]*\.s?v"/.test(init.body);
  if (save) void redraw().catch((error) => console.error(error));
  return answer;
};

async function redraw(): Promise<void> {
  const answer = await send('/digital/draw', { method: 'POST' });
  const body: { changed?: string[]; kept?: string[]; error?: string } = await answer.json();
  if (body.kept?.length) await DisplayInfoMessage(body.kept.join('\n'));
  if (!body.changed?.length) return;
  // this window's copies of the drawn sheets are old now: a Save must leave them as the generator wrote them
  window.dispatchEvent(new CustomEvent('rocket:redrawn', { detail: { files: body.changed } }));
  const ask = `The digital block was drawn again from the Verilog (${body.changed.join(', ')}). Until you reload, Save does not write those files from this window. Save your work first. Reload now? (The app opens again at the Project Manager.)`;
  if (await IsOK(ask)) window.location.reload();
}

// Once when the editor loads, so that a copy kept while the app started is said too.
void redraw().catch(() => undefined);

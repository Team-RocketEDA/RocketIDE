// SPDX-License-Identifier: GPL-3.0-or-later
// A double-click on a named part of the schematic opens its source beside it, on a Verilog sheet its
// Design view. The patched selection tool asks here (patches/0003); opens.ts says which.
import { openRocketWindow } from '../designer/src/rocket/windows.js';
import { opens } from './opens.js';

let named = new Set<string>();
/** Sheets that are a Verilog module: going down into one opens its Design view. */
let designs = new Map<string, string>();

async function load(): Promise<void> {
  const answer = await fetch('/code/project', { headers: { 'x-code-token': sessionStorage.getItem('codetoken') ?? '' } });
  if (!answer.ok) return;
  const project: { blocks: { name: string; source: string | null; module: string | null }[] } = await answer.json();
  named = new Set(project.blocks.filter((b) => b.source).map((b) => b.name));
  designs = new Map(project.blocks.flatMap((b) => (b.module ? [[b.name, b.module] as const] : [])));
}

const refresh = () => void load().catch(() => undefined);
refresh();
window.addEventListener('rocket:saved', refresh);

(globalThis as { __rocketedaOpenBlock?: (name: string, sheet?: boolean) => boolean }).__rocketedaOpenBlock = (name, sheet = false) => {
  const does = opens(name, sheet, designs, named);
  if (does === 'ziro') return false;
  openRocketWindow({ kind: 'code', beside: 'schematic', detail: does === 'design' ? { design: designs.get(name)! } : { block: name } });
  return true;
};

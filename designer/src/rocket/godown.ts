// SPDX-License-Identifier: GPL-3.0-or-later
// Another window asking to go down into a block that has blocks inside: openRocketWindow({ kind:
// 'schematic', detail: { block } }). The schematic goes to that sheet, as its hierarchy panel does.
import { SCH_ACTIONS } from '@ziroeda/eeschema/tools/sch_actions.js';
import { onOpenRequest } from './windows.js';

// the schematic frame, as patches/0002 hands it out; only what is used here
type Path = { Last(): { GetName(): string } };
type Frame = {
  Schematic(): { Hierarchy(): Iterable<Path> };
  GetCurrentSheet(): Path;
  GetToolManager(): { RunAction(action: unknown, parameter: unknown): void };
  OnIdle(): void;
};
type Sch = { readLive<T>(read: (frame: Frame) => T): T | null };

// A schematic window that is still opening shows its top sheet again once loaded, so this looks
// until the sheet has stayed for a second.
function goDown(block: string, tries: number, stayed = 0): void {
  const there = (globalThis as { __rocketedaSch?: Sch }).__rocketedaSch?.readLive((frame) => {
    if (frame.GetCurrentSheet().Last().GetName() === block) return true;
    for (const path of frame.Schematic().Hierarchy()) {
      if (path.Last().GetName() !== block) continue;
      frame.GetToolManager().RunAction(SCH_ACTIONS.changeSheet, path);
      frame.OnIdle();
      break;
    }
    return false;
  });
  const held = there ? stayed + 1 : 0;
  if (held < 4 && tries > 0) window.setTimeout(() => goDown(block, tries - 1, held), 250);
}

onOpenRequest(({ kind, detail }) => {
  const block = (detail as { block?: unknown } | undefined)?.block;
  if (kind === 'schematic' && typeof block === 'string') goDown(block, 40);
});

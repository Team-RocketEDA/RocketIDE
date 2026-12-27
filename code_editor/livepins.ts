// SPDX-License-Identifier: GPL-3.0-or-later
// A block's Verilog ports, written onto its sheet symbol and the hierarchical labels inside it, as
// one undo step of the open schematic. Only what changed in the code is touched.
import { ACTIONS } from '@ziroeda/common/tool/actions.js';
import { FIELD_T } from '@ziroeda/common/template_fieldnames.js';
import type { SchScriptApi } from '@ziroeda/eeschema';
import { SCH_COMMIT } from '@ziroeda/eeschema/sch_commit.js';
import type { SCH_EDIT_FRAME } from '@ziroeda/eeschema/sch_edit_frame.js';
import { LABEL_FLAG_SHAPE, SCH_HIERLABEL, SCH_LABEL_BASE, SPIN_STYLE } from '@ziroeda/eeschema/sch_label.js';
import type { SCH_SCREEN } from '@ziroeda/eeschema/sch_screen.js';
import { SCH_SHEET } from '@ziroeda/eeschema/sch_sheet.js';
import { SCH_SHEET_PIN, SHEET_SIDE } from '@ziroeda/eeschema/sch_sheet_pin.js';

export type Port = { name: string; direction: 'input' | 'output' | 'inout'; width: number };

export const schematic = (): SchScriptApi | undefined =>
  (globalThis as { __rocketedaSch?: SchScriptApi }).__rocketedaSch;

const STEP = 50800; // 5.08 mm between pins
const bare = (name: string) => name.replace(/\[.*\]$/, '');
const busName = (name: string, width: number) => (width > 1 ? `${name}[${width - 1}..0]` : name);
const shape = (direction: Port['direction']) =>
  direction === 'input' ? LABEL_FLAG_SHAPE.L_INPUT : direction === 'output' ? LABEL_FLAG_SHAPE.L_OUTPUT : LABEL_FLAG_SHAPE.L_BIDI;

function findSheet(frame: SCH_EDIT_FRAME, name: string): { sheet: SCH_SHEET; screen: SCH_SCREEN } | null {
  for (const path of frame.Schematic().Hierarchy()) {
    const screen = path.LastScreen();
    if (!screen) continue;
    for (const item of screen.Items()) if (item instanceof SCH_SHEET && item.GetName() === name) return { sheet: item, screen };
  }
  return null;
}

/** Which pin stands for which port: the same name, else a pin whose name the port's begins with. */
function pinOf(ports: Port[], pins: SCH_SHEET_PIN[]): Map<string, SCH_SHEET_PIN> {
  const map = new Map<string, SCH_SHEET_PIN>();
  const free = new Set(pins);
  for (const port of ports)
    for (const pin of free)
      if (bare(pin.GetText()) === port.name) {
        map.set(port.name, pin);
        free.delete(pin);
        break;
      }
  for (const port of ports)
    if (!map.has(port.name))
      for (const pin of free)
        if (port.name.startsWith(`${bare(pin.GetText())}_`)) {
          map.set(port.name, pin);
          free.delete(pin);
          break;
        }
  return map;
}

/** Ports of \a names that have no pin on the block's sheet now (an undo took it away). */
export function missing(block: string, ports: Port[], names: ReadonlySet<string>): string[] {
  const wanted = ports.filter((p) => names.has(p.name));
  if (!wanted.length) return [];
  return (
    schematic()?.readLive?.((frame) => {
      const found = findSheet(frame, block);
      if (!found) return [];
      const have = pinOf(ports, found.sheet.GetPins());
      return wanted.filter((p) => !have.has(p.name)).map((p) => p.name);
    }) ?? []
  );
}

export function differs(a: Port[], b: Port[]): boolean {
  return JSON.stringify(a) !== JSON.stringify(b);
}

/** Returns what was changed, in words; throws when the schematic cannot be edited. */
export async function applyPorts(block: string, before: Port[], after: Port[], again: string[] = []): Promise<string[]> {
  /** The two sheets the pins go onto; null for one that already held something unsaved of the person's. */
  let pinned: { sheet: string | null; inner: string | null } | null = null;
  const api = schematic();
  if (!api?.editLive) throw new Error('the schematic is not open');
  const done: string[] = [];
  const messages = await api.editLive(async (frame) => {
    const found = findSheet(frame, block);
    const child = found?.sheet.GetScreen();
    if (!found || !child) throw new Error(`no sheet named ${block} in the open schematic`);
    const { sheet, screen } = found;
    // A selected item is hidden from the drawing and painted as the selection. Editing it like that, then
    // undo and redo, leaves it hidden with nothing selected: it vanishes from the screen.
    frame.GetToolManager()!.RunAction(ACTIONS.selectionClear);
    // a sheet with nothing unsaved of the person's is written again along with the drawn sheets (disk.ts)
    const file = screen.GetFileName().split('/').pop()!;
    const inner = child.GetFileName().split('/').pop()!;
    const page = window as { rocketUnsaved?: () => Record<string, string[] | null> };
    const waiting = page.rocketUnsaved?.().schematic ?? [];
    pinned = { sheet: waiting.includes(file) ? null : file, inner: waiting.includes(inner) ? null : inner };
    const commit = new SCH_COMMIT(frame);
    commit.Modify(sheet, screen);
    const pins = pinOf(before, sheet.GetPins());
    const inside = () => [...child.Items()].filter((i): i is SCH_LABEL_BASE & typeof i => i instanceof SCH_LABEL_BASE);
    const relabel = (from: string, to: string) => {
      for (const label of inside())
        if (label.GetText() === from || label.GetText() === bare(from)) {
          commit.Modify(label, child);
          label.SetText(label.GetText() === from ? to : bare(to));
        }
    };

    const removed = before.filter((p) => !after.some((q) => q.name === p.name));
    let added = after.filter((q) => !before.some((p) => p.name === q.name) || (again.includes(q.name) && !pins.has(q.name)));
    // Same place, direction and width under a new name is a rename: the pin stays, and so does its wire.
    for (const old of [...removed]) {
      const at = before.indexOf(old);
      const next = added.find((q) => q.direction === old.direction && q.width === old.width && (after.indexOf(q) === at || (added.length === 1 && removed.length === 1)));
      const pin = pins.get(old.name);
      if (!next || !pin) continue;
      const text = next.width > 1 && pin.GetText() !== old.name ? busName(next.name, next.width) : next.name;
      relabel(pin.GetText(), text);
      pin.SetText(text);
      done.push(`renamed ${old.name} to ${next.name}`);
      added = added.filter((q) => q !== next);
      removed.splice(removed.indexOf(old), 1);
    }
    for (const next of after) {
      const old = before.find((p) => p.name === next.name);
      const pin = pins.get(next.name);
      if (!old || !pin || old.width === next.width) continue;
      const text = busName(bare(pin.GetText()), next.width);
      relabel(pin.GetText(), text);
      pin.SetText(text);
      done.push(`${next.name} is now ${next.width} bit`);
    }
    for (const old of removed) {
      const pin = pins.get(old.name);
      if (!pin) continue;
      for (const label of inside())
        if (label instanceof SCH_HIERLABEL && label.GetText() === pin.GetText()) {
          frame.RemoveFromScreen(label, child);
          commit.Removed(label, child);
        }
      sheet.RemovePin(pin);
      done.push(`removed ${old.name}`);
    }
    for (const port of added) {
      const left = port.direction === 'input';
      const text = busName(port.name, port.width);
      const top = sheet.GetPosition();
      const x = left ? top.x : top.x + sheet.GetSize().x;
      const used = sheet.GetPins().filter((p) => p.GetPosition().x === x).map((p) => p.GetPosition().y);
      // Half a step under the last pin on that side: it often still fits inside the box.
      const y = used.length ? Math.max(...used) + STEP / 2 : top.y + STEP / 2;
      if (y > top.y + sheet.GetSize().y - STEP / 2) {
        sheet.Resize({ x: sheet.GetSize().x, y: y - top.y + STEP / 2 });
        // The box grows downward: its "File:" line moves above the name, clear of what lies below.
        const file = sheet.GetField(FIELD_T.SHEET_FILENAME);
        const name = sheet.GetField(FIELD_T.SHEET_NAME);
        if (file && name) file.SetPosition({ x: name.GetPosition().x, y: name.GetPosition().y - (STEP * 3) / 4 });
      }
      const pin = new SCH_SHEET_PIN(sheet, { x, y }, text);
      pin.SetSide(left ? SHEET_SIDE.LEFT : SHEET_SIDE.RIGHT);
      pin.SetShape(shape(port.direction));
      sheet.AddPin(pin);

      const column = inside().filter((l): l is SCH_HIERLABEL & typeof l => l instanceof SCH_HIERLABEL);
      const same = column.filter((l) => (l.GetShape() === LABEL_FLAG_SHAPE.L_INPUT) === left);
      const last = (same.length ? same : column).reduce<{ x: number; y: number } | null>(
        (low, l) => (!low || l.GetPosition().y > low.y ? l.GetPosition() : low),
        null,
      );
      const label = new SCH_HIERLABEL({ x: last?.x ?? 635000, y: (last?.y ?? 254000) + STEP }, text);
      label.SetShape(shape(port.direction));
      label.SetSpinStyle(new SPIN_STYLE(SPIN_STYLE.LEFT));
      label.SetParent(child);
      frame.AddToScreen(label, child);
      commit.Added(label, child);
      done.push(`added ${text}`);
    }
    if (!done.length) return null;
    commit.Push('Update pins from Verilog');
    return [screen, child];
  });
  if (done.length && pinned) window.dispatchEvent(new CustomEvent('rocket:pinned', { detail: pinned }));
  if (done.length && (messages === null || messages.length)) throw new Error(messages?.join('; ') ?? 'the schematic is not open');
  return done;
}

// SPDX-License-Identifier: GPL-3.0-or-later
// A text box that begins "plot:" gets a live plot laid over it. The box stays an ordinary KiCad text
// box: the editor's own tools move, resize, undo and save it. "Place Plot" (patch 0009) draws one.
import { ACTIONS } from '@ziroeda/common/tool/actions.js';
import { SCH_COMMIT } from '@ziroeda/eeschema/sch_commit.js';
import type { SCH_EDIT_FRAME } from '@ziroeda/eeschema/sch_edit_frame.js';
import { SCH_TEXTBOX } from '@ziroeda/eeschema/sch_textbox.js';
import { schematic } from '../code_editor/livepins.js';
import { openRocketWindow } from '../designer/src/rocket/windows.js';
import { ask } from './form.js';
import { over, reconcile } from './place.js';
import { createPlot } from './plot.js';
import { fetchRuns, parseSpec, writeSpec, type Run, type Spec } from './signals.js';

const NOTE = 'One X for all signals, or one X for each Y, in order.';

type Laid = { box: SCH_TEXTBOX; host: HTMLDivElement; plot: ReturnType<typeof createPlot>; drawn: string; at: string };
const laid = new Map<SCH_TEXTBOX, Laid>();
let runs: Run[] = [];
let said = 'reading the results…';
let version = 0; // of the results: a new one redraws every plot
let frame: SCH_EDIT_FRAME | null = null;
// World to screen as the drawing was last painted. The view moves before the repaint that shows it, and a
// plot placed from the newer view runs a frame ahead of its box.
let painted: { x: number; y: number; k: number } | null = null;
const W = 1_000_000;
type View = { ToScreen(p: { x: number; y: number }): { x: number; y: number } };
type Panel = {
  window: { canvas: HTMLCanvasElement };
  GetView(): View;
  GetGAL(): { GetScreenPixelSize(): { x: number; y: number } };
  DoRePaint(skip?: boolean): boolean;
};
function remember(view: View) {
  const o = view.ToScreen({ x: 0, y: 0 });
  painted = { x: o.x, y: o.y, k: (view.ToScreen({ x: W, y: 0 }).x - o.x) / W };
}

let read = '';
async function refresh() {
  const next = await fetchRuns();
  const now = JSON.stringify(next);
  if (now === read) return;
  read = now;
  ({ runs, said } = next);
  version++;
}

// the box says what is drawn: an x left empty is written as the run's own, time mostly
function filled(spec: Spec): Spec {
  const base = runs.find((r) => r.key === spec.run)?.base;
  return spec.x.length || !base ? spec : { ...spec, x: [base] };
}

async function save(box: SCH_TEXTBOX, spec: Spec) {
  await schematic()?.editLive?.(async (f) => {
    const screen = f.GetScreen()!;
    f.GetToolManager()!.RunAction(ACTIONS.selectionClear);
    const commit = new SCH_COMMIT(f);
    commit.Modify(box, screen);
    box.SetText(writeSpec(spec));
    commit.Push('Plot signals');
    return [screen];
  });
}

async function edit(box: SCH_TEXTBOX) {
  await refresh();
  const spec = parseSpec(box.GetText());
  if (!spec) return;
  const next = await ask(runs, spec, said || NOTE);
  if (next && writeSpec(filled(next)) !== box.GetText()) await save(box, filled(next));
}

/** What patch 0009's drawing and selection tools call. */
const hooks = globalThis as {
  __rocketedaPlotPlaced?: (box: SCH_TEXTBOX) => Promise<boolean>;
  __rocketedaPlotEdit?: (box: SCH_TEXTBOX) => boolean;
};
// a box just drawn: its text is set before it enters the sheet, so placing it is one undo step
hooks.__rocketedaPlotPlaced = async (box) => {
  await refresh();
  const run = (runs.find((r) => !r.age) ?? runs[0])?.key ?? '';
  const spec = await ask(runs, { run, x: [], y: [] }, said || NOTE);
  if (!spec) return false;
  box.SetText(writeSpec(filled(spec)));
  return true;
};
hooks.__rocketedaPlotEdit = (box) => {
  if (!parseSpec(box.GetText())) return false;
  void edit(box);
  return true;
};

function drop(entry: Laid) {
  entry.plot.destroy();
  entry.host.remove();
}

function lay(box: SCH_TEXTBOX, canvas: HTMLCanvasElement): Laid {
  const host = document.createElement('div');
  host.className = 'rk-plot';
  const entry: Laid = {
    box,
    host,
    drawn: '',
    at: '',
    plot: createPlot(host, [
      { label: 'Edit', title: 'Run, X and Y', click: () => void edit(box) },
      { label: 'Open in tab', title: 'This plot, full size', click: () => openRocketWindow({ kind: 'plots', detail: parseSpec(box.GetText()) }) },
    ]),
  };
  host.addEventListener('dblclick', (e) => {
    if (!(e.target as Element).closest('button')) void edit(box);
  });
  // wheel and the panning buttons belong to the schematic, also over a plot
  host.addEventListener('wheel', (e) => (e.preventDefault(), canvas.dispatchEvent(new WheelEvent('wheel', e))), { passive: false });
  host.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button === 0) return;
      e.preventDefault();
      for (const each of laid.values()) each.host.style.visibility = 'hidden';
      canvas.dispatchEvent(new PointerEvent('pointerdown', e));
      canvas.dispatchEvent(new MouseEvent('mousedown', e));
      addEventListener('pointerup', () => laid.forEach((each) => (each.host.style.visibility = '')), { once: true });
    },
    true,
  );
  return entry;
}

/** Lay every plot of the sheet on screen over its box, as the view shows it now. */
function sync() {
  const panel = frame?.GetCanvas() as unknown as Panel | undefined;
  const canvas = panel?.window.canvas;
  const boxes = new Map<SCH_TEXTBOX, Spec>();
  const shows = !!(frame && panel && canvas?.isConnected && canvas.offsetParent !== null);
  if (shows)
    for (const item of frame!.GetScreen()?.Items() ?? []) {
      const spec = item instanceof SCH_TEXTBOX ? parseSpec(item.GetText()) : null;
      if (spec) boxes.set(item as SCH_TEXTBOX, spec);
    }
  reconcile(boxes.keys(), laid, (box) => lay(box, canvas!), drop);
  if (!boxes.size) return;
  const parent = canvas!.parentElement!;
  if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
  const ratio = canvas!.clientWidth / panel!.GetGAL().GetScreenPixelSize().x;
  if (!painted) remember(panel!.GetView());
  for (const [item, spec] of boxes) {
    const entry = laid.get(item)!;
    if (entry.host.parentElement !== parent) parent.append(entry.host);
    const offset = { x: canvas!.offsetLeft, y: canvas!.offsetTop };
    const { x, y, w, h } = over(item.GetStart(), item.GetEnd(), painted!, ratio, offset);
    // never over the toolbars or the status bar when the box leaves the screen
    const out = (n: number) => `${Math.max(0, Math.round(n))}px`;
    entry.host.style.clipPath = `inset(${out(offset.y - y)} ${out(x + w - offset.x - canvas!.clientWidth)} ${out(y + h - offset.y - canvas!.clientHeight)} ${out(offset.x - x)})`;
    const at = `${x},${y},${w},${h}`;
    if (at !== entry.at) {
      entry.at = at;
      Object.assign(entry.host.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`, display: w < 40 || h < 30 ? 'none' : '' });
    }
    // a box being moved with M follows the mouse, which is then over the plot: let it through to the editor
    entry.host.classList.toggle('rk-moving', !!(item as unknown as { IsMoving?(): boolean }).IsMoving?.());
    const drawn = `${version}\n${item.GetText()}`;
    if (drawn !== entry.drawn) {
      entry.drawn = drawn;
      entry.plot.show({ spec, run: runs.find((r) => r.key === spec.run), said });
    }
  }
}

// the same while a button pressed outside a plot is held: a drag or a selection must not stop at one
addEventListener('pointerdown', (e) => !(e.target as Element).closest?.('.rk-plot') && document.body.classList.add('rk-hold'), true);
addEventListener('pointerup', () => document.body.classList.remove('rk-hold'), true);

const hooked = new WeakSet<object>();
let asked = 0;
let fetched = -Infinity;
function tick(now: number) {
  if (now - asked > 500) {
    asked = now;
    frame = schematic()?.readLive?.((f) => f) ?? null;
    // Repaint with the drawing, in the same task, so a pan shows both in one picture
    const panel = frame?.GetCanvas() as unknown as Panel | undefined;
    if (panel && !hooked.has(panel)) {
      hooked.add(panel);
      const paint = panel.DoRePaint.bind(panel);
      panel.DoRePaint = (skip) => {
        const done = paint(skip);
        if (done) remember(panel.GetView());
        sync();
        return done;
      };
    }
  }
  // results change when a run ends; read them again only while a plot is on the sheet
  if (laid.size && now - fetched > 3000) {
    fetched = now;
    void refresh();
  }
  sync();
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// SPDX-License-Identifier: GPL-3.0-or-later
// The plot tab: the schematic's plot component filling a window, several under each other, each with
// its own Run, X and Y. Nothing here is saved; a plot to keep goes on a sheet.
import { el, fields } from './form.js';
import { createPlot } from './plot.js';
import { fetchRuns, type Run, type Spec } from './signals.js';

export function createTab(host: HTMLElement) {
  const root = host.appendChild(el('div', 'rk-tab'));
  const note = root.appendChild(el('div', 'rk-said'));
  const list = root.appendChild(el('div'));
  const add = root.appendChild(el('button', '', 'Add plot'));
  let runs: Run[] = [];
  let said = 'reading the results…';
  type Entry = { spec: Spec; plot: ReturnType<typeof createPlot>; form: HTMLElement; box: HTMLElement };
  const entries: Entry[] = [];
  const first = () => (runs.find((r) => !r.age) ?? runs[0])?.key ?? '';
  const draw = (e: Entry) => e.plot.show({ spec: e.spec, run: runs.find((r) => r.key === e.spec.run), said });

  function form(e: Entry) {
    const made = fields(runs, e.spec, () => {}, () => {
      e.spec = made.read();
      draw(e);
    });
    e.form.replaceWith(made.root);
    e.form = made.root;
  }

  function push(spec: Spec) {
    const box = list.appendChild(el('div', 'rk-entry'));
    const placeholder = box.appendChild(el('div'));
    const at = box.appendChild(el('div', 'rk-plot'));
    const entry: Entry = {
      spec,
      box,
      form: placeholder,
      plot: createPlot(at, [
        {
          label: 'Remove',
          title: 'Take this plot off the tab',
          click: () => {
            entry.plot.destroy();
            box.remove();
            entries.splice(entries.indexOf(entry), 1);
          },
        },
      ]),
    };
    entries.push(entry);
    form(entry);
    draw(entry);
    box.scrollIntoView({ block: 'nearest' });
  }
  add.onclick = () => push({ run: first(), x: [], y: [] });

  let read = '';
  let known = '';
  async function refresh() {
    const next = await fetchRuns();
    const now = JSON.stringify(next);
    if (now === read) return;
    read = now;
    ({ runs, said } = next);
    note.textContent = said;
    // the fields are only remade when the names change, so a result arriving does not take the cursor away
    const names = JSON.stringify(runs.map((r) => [r.key, r.what, r.age, r.signals.map((s) => s.name)]));
    for (const e of entries) {
      e.spec.run ||= first();
      if (names !== known) form(e);
      draw(e);
    }
    known = names;
  }

  let timer = 0;
  return {
    async open(spec?: Spec) {
      await refresh();
      if (spec) push(spec);
      else if (!entries.length) {
        const run = runs.find((r) => r.key === first());
        // something to look at: the run's signals that share the first one's unit
        const unit = run?.signals[1]?.unit;
        push({ run: first(), x: [], y: run?.signals.slice(1).filter((s) => s.unit === unit).map((s) => s.name) ?? [] });
      }
    },
    active(on: boolean) {
      clearInterval(timer);
      if (on) timer = window.setInterval(() => void refresh(), 3000);
    },
  };
}

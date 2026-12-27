// SPDX-License-Identifier: GPL-3.0-or-later
// The typed form of a plot: Run, X, Y, with name completion from the run's signals.
import { complete, completions, curvesOf, type Run, type Spec } from './signals.js';
import './plot.css';

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.className = className;
  made.textContent = text;
  return made;
}

const list = (text: string) =>
  text
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean);

/** The three fields. `done` is called on Enter; `read` gives what is typed now. */
export function fields(runs: Run[], spec: Spec, done: () => void, changed?: () => void) {
  const root = el('div', 'rk-fields');
  const run = el('select');
  for (const r of runs) {
    const note = [r.what, r.age].filter(Boolean).join(', ');
    run.add(new Option(note ? `${r.key} (${note})` : r.key, r.key));
  }
  // a run the results do not have now stays chosen, so opening the form does not change it
  if (spec.run && !runs.some((r) => r.key === spec.run)) run.add(new Option(`${spec.run} (no result now)`, spec.run));
  run.value = spec.run || runs[0]?.key || '';
  const row = (label: string, control: HTMLElement) => {
    const line = root.appendChild(el('label', 'rk-field'));
    line.append(el('span', '', label), control);
    return line;
  };
  row('Run', run);
  const chosen = () => runs.find((r) => r.key === run.value);
  const said = el('div', 'rk-said');
  const inputs = (['x', 'y'] as const).map((axis) => {
    const input = el('input');
    // x is written out, time mostly, never left empty
    input.value = (spec[axis].length || axis === 'y' ? spec[axis] : [runs.find((r) => r.key === run.value)?.base ?? 'time']).join(', ');
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.placeholder = axis === 'x' ? '' : 'names, comma separated';
    row(axis.toUpperCase(), input);
    const offers = root.appendChild(el('div', 'rk-offers'));
    const offer = () => {
      const names = document.activeElement === input ? completions(input.value, chosen()) : [];
      offers.replaceChildren(
        ...names.map(({ name, hint }) => {
          const button = el('button', '', name);
          if (hint) button.append(el('small', '', hint));
          button.type = 'button';
          button.onmousedown = (e) => e.preventDefault(); // the field keeps the cursor
          button.onclick = () => {
            input.value = complete(input.value, name);
            offer();
            check();
          };
          return button;
        }),
      );
    };
    input.addEventListener('input', () => (offer(), check()));
    input.addEventListener('focus', offer);
    input.addEventListener('blur', offer);
    input.addEventListener('keydown', (e) => {
      const first = offers.querySelector('button');
      const typing = input.value.split(',').pop()!.trim();
      if (e.key === 'Tab' && !e.shiftKey && first && typing) {
        e.preventDefault();
        first.click();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        done();
      }
    });
    return input;
  });
  const [x, y] = inputs as [HTMLInputElement, HTMLInputElement];
  const read = (): Spec => ({ run: run.value, x: list(x.value), y: list(y.value) });
  const check = () => {
    const now = chosen();
    said.replaceChildren(...(now ? curvesOf(now, read()).problems.map((p) => el('div', '', `${p.name}: ${p.why}`)) : []));
    changed?.();
  };
  // an x still standing at the old run's own (time, mostly) follows to the new run's
  let base = chosen()?.base ?? 'time';
  run.onchange = () => {
    const next = chosen()?.base ?? base;
    if (x.value.trim() === base) x.value = next;
    base = next;
    check();
  };
  // the first look is not a change
  queueMicrotask(check);
  root.append(said);
  return { root, read, first: y };
}

/** The form as a dialog; null when cancelled. */
export function ask(runs: Run[], spec: Spec, note: string): Promise<Spec | null> {
  return new Promise((resolve) => {
    const dialog = el('dialog', 'rk-dialog');
    let result: Spec | null = null;
    const done = () => {
      result = form.read();
      dialog.close();
    };
    const form = fields(runs, spec, done);
    const buttons = el('div', 'rk-buttons');
    const cancel = el('button', '', 'Cancel');
    const ok = el('button', 'rk-ok', 'Plot');
    cancel.onclick = () => dialog.close();
    ok.onclick = done;
    buttons.append(cancel, ok);
    dialog.append(el('h3', '', 'Plot'), form.root, el('div', 'rk-note', note), buttons);
    // the editor's single-key hotkeys must not see what is typed here
    for (const type of ['keydown', 'keyup', 'keypress']) dialog.addEventListener(type, (e) => e.stopPropagation());
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    });
    document.body.append(dialog);
    dialog.showModal();
    form.first.focus();
  });
}

// SPDX-License-Identifier: GPL-3.0-or-later
// Runs and signals from the sims server's results, the text a plot's box holds, and which y goes over
// which x. No screen code here. A signal is rocket-engine's DataSignal (contracts/v1/schemas/arrays),
// cut down to what a plot needs.

/**
 * `name` is what the text box and the legend say: the schematic wire's, else the node of the deck it was read
 * from, else its label. `also` are the other names it may be typed by; `hint` is the simulation's longer one.
 */
export type Signal = { id: string; name: string; also?: string[]; hint?: string; unit: string; values: number[] };

/** One simulation: every signal has one value per point of `base`, its first signal (time, mostly). */
export type Run = {
  key: string;
  title: string;
  /** What was simulated, in two words. */
  what: string;
  /** Recorded earlier, or older than the sources; empty for a current result. */
  age: string;
  base: string;
  signals: Signal[];
};

/** A plot: the run and the two typed lists. An empty list means "not given". */
export type Spec = { run: string; x: string[]; y: string[] };

type Raw = {
  title: string;
  source?: string;
  parts?: string;
  plots?: { x: string; y: string; series: { name: string; net?: string; wire?: string; label?: string; points: [number, number][] }[] }[];
};
/** What `/data` of app/sims/serve answers. */
export type Results = { runs?: Raw[]; stale?: string[]; error?: string; nothing?: string };

const UNITS: Record<string, string> = { volts: 'V', volt: 'V', amps: 'A', 'in steps': 'steps' };

/** "time, µs" -> time in µs; "volts" -> in V; "input code" -> no unit. */
export function axisLabel(label: string): { name: string; unit: string } {
  const comma = label.lastIndexOf(', ');
  if (comma >= 0) {
    const unit = label.slice(comma + 2);
    return { name: label.slice(0, comma), unit: UNITS[unit] ?? unit };
  }
  return UNITS[label] ? { name: label, unit: UNITS[label] } : { name: label, unit: '' };
}

const what = (parts: string) =>
  /ideal parts/i.test(parts)
    ? 'ideal parts'
    : /transistor-level/i.test(parts)
      ? 'transistor level'
      : /simplified/i.test(parts)
        ? 'simplified model'
        : parts.split(/[.:]/)[0]!.trim();

const keyOf = (title: string) =>
  title
    .replace(/^Recorded on [^:]*:\s*/i, '')
    .split(':')[0]!
    .trim();

/** The value at each of `at`, straight lines between the points; the ends are held. */
export function resample(points: [number, number][], at: number[]): number[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  let i = 0;
  return at.map((t) => {
    while (i < sorted.length - 2 && sorted[i + 1]![0] < t) i++;
    const [x0, y0] = sorted[i]!;
    const [x1, y1] = sorted[i + 1] ?? sorted[i]!;
    if (x1 === x0) return t < x0 ? y0 : y1;
    return y0 + (y1 - y0) * Math.min(1, Math.max(0, (t - x0) / (x1 - x0)));
  });
}

/** Every run and every series the results hold; nothing is named here. */
export function runsOf(results: Results): Run[] {
  return (results.runs ?? []).flatMap((raw) => {
    const plots = (raw.plots ?? []).filter((p) => p.series.some((s) => s.points.length));
    if (!plots.length) return [];
    const x = axisLabel(plots[0]!.x);
    // plots of one run over another x would need a second time base: left out, none has one today
    const series = plots
      .filter((p) => p.x === plots[0]!.x)
      .flatMap((p) => p.series.filter((s) => s.points.length).map((s) => ({ ...s, unit: axisLabel(p.y).unit })));
    const base = [...new Set(series.flatMap((s) => s.points.map((p) => p[0])))].sort((a, b) => a - b);
    const key = keyOf(raw.title);
    const recorded = /Recorded on (\d+ \w+)/i.exec(`${raw.title} ${raw.source ?? ''}`)?.[1];
    const signal = (of: { name: string; net?: string; wire?: string; label?: string }, unit: string, values: number[]): Signal => {
      const label = of.label ?? of.name;
      const name = of.wire ?? of.net ?? label;
      const also = [...new Set([of.net, label])].filter((n): n is string => !!n && n !== name);
      // shown beside the name in completion: the longer name, and the deck's where it is not the wire's
      const hint = [label !== name ? label : '', of.net && of.net !== name ? `${of.net} in the simulation` : ''].filter(Boolean).join(', ');
      return { id: `${key}/${name}`, name, ...(also.length ? { also } : {}), ...(hint ? { hint } : {}), unit, values };
    };
    return [
      {
        key,
        title: raw.title,
        // not said twice: the board's run is called what it is made of
        what: what(raw.parts ?? '').toLowerCase() === key.toLowerCase() ? '' : what(raw.parts ?? ''),
        age: recorded ? `recorded ${recorded}` : results.stale?.length ? 'older than the source' : '',
        base: x.name,
        signals: [signal(x, x.unit, base), ...series.map((s) => signal(s, s.unit, resample(s.points, base)))],
      },
    ];
  });
}

const names = (line: string) =>
  line
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);

/** A text box is a plot when its first line begins "plot:". */
export function parseSpec(text: string): Spec | null {
  const lines = text.split('\n');
  const first = /^\s*plot:(.*)$/.exec(lines[0] ?? '');
  if (!first) return null;
  const list = (axis: string) =>
    names(
      lines
        .find((l) => l.trimStart().startsWith(`${axis}:`))
        ?.trim()
        .slice(2) ?? '',
    );
  return { run: first[1]!.trim(), x: list('x'), y: list('y') };
}

export const writeSpec = (spec: Spec) =>
  `plot: ${spec.run}\nx: ${spec.x.join(', ') || 'time'}\ny: ${spec.y.join(', ')}`;

const called = (s: Signal, name: string) => [s.name, ...(s.also ?? [])].some((n) => n.toLowerCase() === name.toLowerCase());

export type Curve = { x: Signal; y: Signal };
export type Problem = { axis: 'x' | 'y'; name: string; why: string };

/** One x for every y, or as many x as y paired in order; what cannot be drawn is said, the rest is drawn. */
export function curvesOf(run: Run, spec: Spec): { curves: Curve[]; problems: Problem[] } {
  const problems: Problem[] = [];
  const curves: Curve[] = [];
  const xs = spec.x.length ? spec.x : [run.base];
  const look = (axis: 'x' | 'y', name: string) => {
    const found = run.signals.find((s) => called(s, name));
    if (!found && !problems.some((p) => p.axis === axis && p.name === name)) problems.push({ axis, name, why: 'no result for it in this run' });
    return found;
  };
  spec.y.forEach((name, i) => {
    const y = look('y', name);
    const wanted = xs.length === 1 ? xs[0]! : xs[i];
    if (wanted === undefined) {
      problems.push({ axis: 'y', name, why: 'no x for it: give one x, or one per y' });
      return;
    }
    const x = look('x', wanted);
    if (x && y) curves.push({ x, y });
  });
  if (xs.length > 1) for (const name of xs.slice(spec.y.length)) problems.push({ axis: 'x', name, why: 'no y for it' });
  return { curves, problems };
}

/** Names that could end the list being typed: those of the run that hold its last entry. */
export function completions(typed: string, run: Run | undefined): Signal[] {
  if (!run) return [];
  const parts = typed.split(',');
  const last = parts.pop()!.trim().toLowerCase();
  const have = new Set(parts.map((p) => p.trim().toLowerCase()));
  return run.signals.filter((s) => {
    const names = [s.name, ...(s.also ?? [])].map((n) => n.toLowerCase());
    return !names.some((n) => have.has(n)) && s.name.toLowerCase() !== last && names.some((n) => n.includes(last));
  });
}

/** The list with its last entry finished as `name`. */
export const complete = (typed: string, name: string) =>
  [...typed.split(',').slice(0, -1).map((p) => p.trim()), name].join(', ');

export async function fetchRuns(): Promise<{ runs: Run[]; said: string }> {
  const runs: Run[] = [];
  const said: string[] = [];
  for (const tab of ['chip', 'board']) {
    try {
      const results = (await (await fetch(`/plot-data?tab=${tab}`)).json()) as Results;
      runs.push(...runsOf(results));
      const why = results.error ?? results.nothing;
      if (why) said.push(`${tab}: ${why}`);
    } catch {
      said.push(`${tab}: the simulation server is not running`);
    }
  }
  return { runs, said: said.join('; ') };
}

// SPDX-License-Identifier: GPL-3.0-or-later
// One plot over a run's signals: the same component lies over a schematic text box and fills the plot
// tab. It knows nothing of the schematic.
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { curvesOf, type Curve, type Run, type Signal, type Spec } from './signals.js';
import { el } from './form.js';

const SERIES = ['#4b8ff0', '#c98500', '#6cc890', '#ef7272'];
const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(3));
const say = (s: Signal) => (s.unit ? `${s.name} (${s.unit})` : s.name);
const once = <T,>(all: T[]) => [...new Set(all)];
const colour = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export type Shown = { spec: Spec; run: Run | undefined; said: string };

export function createPlot(host: HTMLElement, buttons: { label: string; title: string; click: () => void }[]) {
  const bar = host.appendChild(el('div', 'rk-bar'));
  const key = host.appendChild(el('div', 'rk-key'));
  const problems = host.appendChild(el('div', 'rk-problems'));
  const chart = host.appendChild(el('div', 'rk-chart'));
  const tip = el('div', 'rk-tip');
  let shown: Shown | null = null;
  let curves: Curve[] = [];
  let plot: uPlot | null = null;

  // the first y's unit is read on the left; every other unit on the right
  const scaleOf = (y: Signal) => (y.unit === curves[0]?.y.unit ? 'y' : 'y2');
  const alongBase = () => curves.every((c) => c.x.name === shown?.run?.base);

  function hover(u: uPlot) {
    const { left, top } = u.cursor;
    if (!curves.length || left == null || top == null || left < 0) return void (tip.style.display = 'none');
    let best = -1;
    let near = Infinity;
    for (const c of curves)
      for (let i = 0; i < c.x.values.length; i++) {
        const dx = u.valToPos(c.x.values[i]!, 'x') - left;
        const dy = alongBase() ? 0 : u.valToPos(c.y.values[i]!, scaleOf(c.y)) - top;
        const d = dx * dx + dy * dy;
        if (d < near) ((near = d), (best = i));
      }
    if (best < 0) return void (tip.style.display = 'none');
    const line = (s: Signal) => `${s.name}  ${fmt(s.values[best]!)} ${s.unit}`;
    tip.textContent = once([...curves.map((c) => c.x), ...curves.map((c) => c.y)]).map(line).join('\n');
    tip.style.display = 'block';
    tip.style.left = `${Math.max(0, Math.min(left + 55, chart.clientWidth - tip.offsetWidth - 4))}px`;
    tip.style.top = `${Math.max(top - 10, 2)}px`;
  }

  function build() {
    plot?.destroy();
    plot = null;
    const w = chart.clientWidth;
    const h = chart.clientHeight;
    if (!curves.length || w < 60 || h < 40) return;
    const xy = !alongBase();
    const axis = (scale: string, label: string, side?: number): uPlot.Axis => ({
      scale,
      ...(side === undefined ? {} : { side }),
      stroke: colour('--text-soft'),
      grid: { show: side !== 1, stroke: colour('--border'), width: 1 },
      ticks: { stroke: colour('--border') },
      font: '11px system-ui',
      labelFont: '11px system-ui',
      label: w > 260 ? label : undefined,
      labelSize: 16,
      size: 40,
    });
    const named = (side: string) => {
      const on = once(curves.filter((c) => scaleOf(c.y) === side).map((c) => c.y));
      const units = once(on.map((s) => s.unit)).filter(Boolean);
      return on.length === 1 ? say(on[0]!) : units.join(', ');
    };
    const line = (c: Curve, i: number): uPlot.Series => ({
      label: c.y.name,
      scale: scaleOf(c.y),
      stroke: SERIES[i % SERIES.length]!,
      width: 1.5,
      points: { show: false },
    });
    // against another signal the points are joined in the order they happened
    const trail =
      (c: Curve): uPlot.Series.PathBuilder =>
      (u) => {
        const path = new Path2D();
        c.x.values.forEach((v, k) => {
          const px = u.valToPos(v, 'x', true);
          const py = u.valToPos(c.y.values[k]!, scaleOf(c.y), true);
          if (k) path.lineTo(px, py);
          else path.moveTo(px, py);
        });
        return { stroke: path, clip: undefined, fill: undefined } as uPlot.Series.Paths;
      };
    const two = curves.some((c) => scaleOf(c.y) === 'y2');
    const options = {
      width: w,
      height: h,
      mode: (xy ? 2 : 1) as uPlot.Mode,
      legend: { show: false },
      cursor: { drag: { x: true, y: xy, setScale: true }, points: { show: false } },
      scales: { x: { time: false }, y: {}, ...(two ? { y2: {} } : {}) },
      axes: [
        axis('x', once(curves.map((c) => say(c.x))).join(', ')),
        axis('y', named('y')),
        ...(two ? [axis('y2', named('y2'), 1)] : []),
      ],
      series: xy
        ? [{}, ...curves.map((c, i) => ({ ...line(c, i), paths: trail(c), facets: [{ scale: 'x', auto: true }, { scale: scaleOf(c.y), auto: true }] }))]
        : [{}, ...curves.map(line)],
      hooks: { setCursor: [hover] },
    } as uPlot.Options;
    const data = xy
      ? [null, ...curves.map((c) => [c.x.values, c.y.values])]
      : [curves[0]!.x.values, ...curves.map((c) => c.y.values)];
    plot = new uPlot(options, data as unknown as uPlot.AlignedData, chart);
    chart.append(tip);
  }

  function head() {
    const { spec, run, said } = shown!;
    bar.replaceChildren(el('b', '', spec.run || 'no run chosen'));
    bar.title = run?.title ?? '';
    if (run) bar.append(el('span', 'rk-what', run.what));
    if (run?.age) bar.append(el('span', 'rk-age', run.age));
    const gap = bar.appendChild(el('span'));
    gap.style.flex = '1';
    for (const each of buttons) {
      const button = bar.appendChild(el('button', '', each.label));
      button.title = each.title;
      button.onclick = each.click;
    }
    const found = run ? curvesOf(run, spec) : { curves: [], problems: [] };
    curves = found.curves;
    key.replaceChildren(
      ...curves.map((c, i) => {
        const item = el('span', '', `— ${c.y.name}${c.x.name === run!.base ? '' : ` / ${c.x.name}`}`);
        item.style.color = SERIES[i % SERIES.length]!;
        return item;
      }),
    );
    const lines = found.problems.map((p) => `${p.name}: ${p.why}`);
    if (!run) lines.push(said || `no run named "${spec.run}" in the results`);
    else if (!spec.y.length) lines.push('type the signals to plot: the Edit button');
    problems.replaceChildren(...lines.map((text) => el('div', '', text)));
  }

  // the chart takes what the lines above it leave
  const sized = new ResizeObserver(() => {
    const w = chart.clientWidth;
    const h = chart.clientHeight;
    if (!plot || plot.width > 260 !== w > 260) build();
    else if (plot.width !== w || plot.height !== h) plot.setSize({ width: w, height: h });
  });
  sized.observe(chart);

  return {
    show(next: Shown) {
      shown = next;
      head();
      build();
    },
    destroy() {
      sized.disconnect();
      plot?.destroy();
    },
  };
}

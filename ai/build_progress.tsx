// SPDX-License-Identifier: GPL-3.0-or-later
// The chip build's stages in the chat, read from the project's result files (out/stages.json and
// out/check.json), so a build started from a terminal shows too. A stage with no result says so.
import { useEffect, useState } from 'react';

declare const __ROCKET_VIEW__: number; // the layout server, which serves the project's result files

interface Row {
  name: string;
  state: string; // 'not run', 'running', 'PASS', 'FAIL', ...
  seconds?: number;
  detail?: string;
}
interface Results {
  project: string;
  stages: { name: string; state: string; seconds: number; detail: string }[];
  checks: { check: string; title: string; verdict: string; detail: string; outdated?: boolean }[];
}

const WANTED = [
  'Verilog',
  'simulation',
  'schematic sheets',
  'synthesis',
  'place and route',
  'DRC',
  'LVS',
];
const NAMES: Record<string, string> = { drc: 'DRC', lvs: 'LVS', sim: 'simulation' }; // check.json's ids
const MARK: Record<string, string> = { PASS: '✓', FAIL: '✗', running: '…' };
const COLOUR: Record<string, string> = { PASS: '#58b368', FAIL: '#e5534b', running: '#d9a441' };

function rows(results: Results): Row[] {
  const found = new Map<string, Row>();
  for (const stage of results.stages) {
    const name = stage.name === 'testbench' ? 'simulation' : stage.name;
    found.set(name, { ...stage, name });
  }
  for (const check of results.checks) {
    const name = NAMES[check.check] ?? check.title;
    found.set(name, {
      name,
      state: check.outdated ? 'outdated' : check.verdict,
      detail: check.detail,
    });
  }
  const extra = [...found.keys()].filter((name) => !WANTED.includes(name));
  return [...WANTED, ...extra].map((name) => found.get(name) ?? { name, state: 'not run' });
}

export function BuildProgress({ project }: { project: string | null }) {
  const [results, setResults] = useState<Results | null>(null);
  useEffect(() => {
    if (!__ROCKET_VIEW__) return;
    let gone = false;
    const read = () =>
      void fetch(`http://127.0.0.1:${__ROCKET_VIEW__}/api/results`)
        .then((answer) => answer.json() as Promise<Results>)
        .then((got) => !gone && setResults(got))
        .catch(() => !gone && setResults(null)); // no chip project is served
    const changed = (event: Event) => {
      const { files } = (event as CustomEvent<{ files?: { name: string }[] }>).detail;
      // the results, and every file they were made from
      if ((files ?? []).some((file) => /^(out|source|netlist)\/|\.gds$/.test(file.name))) read();
    };
    read();
    window.addEventListener('rocket:files', changed);
    return () => {
      gone = true;
      window.removeEventListener('rocket:files', changed);
    };
  }, [project]);

  // only the open project's own build, and only once there is one
  if (!results || results.project !== project || !(results.stages.length || results.checks.length))
    return null;
  return (
    <div
      data-testid="build-progress"
      style={{ padding: '6px 10px', borderBottom: '1px solid #ffffff1f', fontSize: 12 }}
    >
      <div style={{ opacity: 0.7, marginBottom: 4 }}>Chip build · agent: Claude Code</div>
      {rows(results).map((row) => (
        <div
          key={row.name}
          title={row.detail}
          style={{ display: 'flex', gap: 8, lineHeight: '18px' }}
        >
          <span style={{ width: 12, color: COLOUR[row.state] ?? '#888' }}>
            {MARK[row.state] ?? '·'}
          </span>
          <span style={{ flex: 1 }}>{row.name}</span>
          <span style={{ color: COLOUR[row.state] ?? '#888' }}>
            {row.state}
            {row.seconds ? ` ${row.seconds} s` : ''}
          </span>
        </div>
      ))}
    </div>
  );
}

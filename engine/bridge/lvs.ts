// SPDX-License-Identifier: GPL-3.0-or-later
export interface LvsAnswer {
  verdict: 'PASS' | 'FAIL' | 'ERROR';
  findings: { rule?: string; message?: string }[];
  log: string;
}

export async function compareLayout(
  target: string,
  schematic: string,
  cell: string,
  unsaved: boolean,
): Promise<LvsAnswer> {
  if (unsaved) return { verdict: 'ERROR', findings: [], log: 'Save the layout before running LVS.' };
  try {
    const response = await fetch('/engine/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'lvs', target, options: { schematic, ...(cell ? { cell } : {}) } }),
    });
    const answer = await response.json();
    if (response.ok && ['PASS', 'FAIL', 'ERROR'].includes(answer?.verdict)) return answer;
    return { verdict: 'ERROR', findings: [], log: answer?.error ?? `Engine returned HTTP ${response.status}.` };
  } catch (error) {
    return { verdict: 'ERROR', findings: [], log: String(error) };
  }
}

// SPDX-License-Identifier: GPL-3.0-or-later
// The engine's answer (POST /engine/run, op "drc") as the markers of KiCad's DRC dialog. The verdict
// is the engine's, never decided here; anything that is not a clean PASS leaves at least one marker.

export interface Finding {
  rule?: string;
  message?: string;
  layer?: string;
  boxes?: [number, number, number, number][]; // [x0, y0, x1, y1] in nm, y up as in the GDS
}
export interface Answer {
  verdict?: 'PASS' | 'FAIL' | 'ERROR';
  findings?: Finding[];
  log?: string;
}
export interface Marker {
  text: string;
  x: number;
  y: number; // the editor's: nm, y down
  layer: string;
}

const known = (answer: Answer | null | undefined): 'PASS' | 'FAIL' | 'ERROR' =>
  answer?.verdict === 'PASS' || answer?.verdict === 'FAIL' ? answer.verdict : 'ERROR';

export function markers(answer: Answer | null | undefined): Marker[] {
  const made: Marker[] = [];
  for (const finding of answer?.findings ?? []) {
    const text = [finding.rule, finding.message].filter(Boolean).join(': ') || 'violation';
    const layer = finding.layer ?? '';
    if (!finding.boxes?.length) made.push({ text: `${text} (no place given)`, x: 0, y: 0, layer });
    for (const [x0, y0, x1, y1] of finding.boxes ?? [])
      made.push({ text, x: Math.round((x0 + x1) / 2), y: -Math.round((y0 + y1) / 2), layer });
  }
  const verdict = known(answer);
  if (!made.length && verdict !== 'PASS') {
    const why = answer?.log?.trim().split('\n').at(-1) || 'the engine gave no details';
    made.push({ text: `DRC ${verdict}: ${why}`, x: 0, y: 0, layer: '' });
  }
  return made;
}

export const statusLine = (answer: Answer | null | undefined): string => `Engine DRC: ${known(answer)}`;

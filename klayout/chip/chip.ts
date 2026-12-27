// SPDX-License-Identifier: GPL-3.0-or-later
// What the PCB editor asks when its project is a chip. ZIRO's own files import only this
// (patches/0011-chip-layout.patch); the types of project are in features.ts.
import { FEATURES, type LayoutProfile, type ProjectType } from '../../designer/src/rocket/features.js';
import { type Answer, markers, statusLine } from './findings.js';

export { markers, statusLine };

export const chip = {
  type: 'board' as ProjectType,
  gds: '',
  unsaved: false, // set by the editor: DRC checks the saved GDS, never what is only on screen
  drcState: 'DRC: not checked', // the engine's last verdict, for the status bar
  get on(): boolean {
    return chip.type === 'chip';
  },
  get profile(): LayoutProfile {
    return FEATURES[chip.type];
  },
};

/** What each project on disk is, read once when it is opened (disk.ts). */
const told = new Map<string, { type: ProjectType; gds: string }>();

export async function loadProjectType(doc: string): Promise<void> {
  const answer = await fetch(`/api/layout?doc=${encodeURIComponent(doc)}`)
    .then((got) => (got.ok ? (got.json() as Promise<{ type?: string; gds?: string }>) : {}))
    .catch(() => ({}))
    .then((got): { type?: string; gds?: string } => got);
  told.set(doc, { type: answer.type === 'chip' ? 'chip' : 'board', gds: answer.gds ?? '' });
}

/** The type of a project already read from disk, for the home page's tiles. */
export const projectType = (doc: string | undefined): ProjectType => told.get(doc ?? '')?.type ?? 'board';

/** Called by the editor as it mounts: the project it shows is the one asked about from here on. */
export function showProject(doc: string | undefined): void {
  const found = told.get(doc ?? '') ?? { type: 'board' as const, gds: '' };
  chip.type = found.type;
  chip.gds = found.gds;
}

export async function drc(): Promise<Answer> {
  const answer = await ask();
  chip.drcState =
    answer.verdict === 'PASS' ? 'DRC: clean' : answer.verdict === 'FAIL' ? `DRC: ${markers(answer).length} errors` : 'DRC: not checked';
  return answer;
}

async function ask(): Promise<Answer> {
  if (chip.unsaved) return { verdict: 'ERROR', log: 'Save first: DRC checks the saved GDS, not the unsaved changes.' };
  try {
    const answer = await fetch('/engine/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'drc', target: chip.gds, options: {} }),
    });
    const text = await answer.text();
    if (!answer.ok) return { verdict: 'ERROR', log: `the engine answered ${answer.status}: ${text.slice(0, 200)}` };
    return JSON.parse(text);
  } catch (error) {
    return { verdict: 'ERROR', log: `the engine does not answer: ${error instanceof Error ? error.message : error}` };
  }
}

// SPDX-License-Identifier: GPL-3.0-or-later
// The projects on disk. ZIRO keeps projects in the browser's store; ours are folders of KiCad files.
// At start each folder is read into the store, and every Save goes back to it (app/ziro/files.mjs).
import { loadProjectType } from '../../../klayout/chip/chip.js';
import { DisplayErrorMessage } from '@ziroeda/common/confirm.js';
import { readSchematic, serializeSchematic } from '@ziroeda/eeschema';
import {
  cloudIdentityOf,
  deleteProjectPath,
  listProjectFiles,
  listProjects,
  saveProject,
  updateProjectFiles,
} from '../home/projectStore.js';
import { parse } from '../../../libs/sexpr/index.js';
import { reportUnsaved } from '../../../agent/approve/unsaved.js';
import './godown.js';
import '../../../plots/overlay.js';
import { writer } from '../../../server/writes.js';
import { mirror, projects, waiting, type Change } from './saves.js';

type File = { name: string; text: string };

let open = false;
/** The project Approve covers. */
let first = '';
/** The projects read from disk. */
const docs = new Set<string>();

type Project = { doc: string; files: File[]; designs: string[] };

async function read(doc?: string): Promise<Project | undefined> {
  const answer = await fetch(doc ? `/api/project?doc=${encodeURIComponent(doc)}` : '/api/project');
  return answer.ok ? answer.json() : undefined;
}

async function load(project: Project): Promise<string> {
  await loadProjectType(project.doc); // a board or a chip: the layout editor asks as it mounts
  const enc = new TextEncoder();
  const files = project.files.map((f) => ({ name: f.name, bytes: enc.encode(f.text) }));
  disk.read(project.doc, project.files);
  docs.add(project.doc);
  const there = (await listProjects()).find((p) => p.name === project.doc);
  // the disk is the truth: what the store still holds from last time is written over or removed
  const id = there ? there.id : await saveProject(project.doc, files);
  if (there) await mirror({ list: listProjectFiles, remove: deleteProjectPath, update: updateProjectFiles }, id, files);
  return id;
}

/** Reads the folders into the store and gives the first project's address. */
export async function openFromDisk(): Promise<string | undefined> {
  // ZIRO draws the board in a worker, and in a narrow pane (under about 650 px) that worker starts on a
  // canvas its side panes squeeze to 10 px: the board then stays black, even once the pane is wide.
  // This is ZIRO's own switch for drawing on the page instead, read when a board window mounts.
  window.localStorage.setItem('ze.renderWorker', '0');
  const project = await read();
  if (!project) return undefined;
  // the chat pane is on in this app; ZIRO reads the switch after it has rewritten the address
  window.sessionStorage.setItem('ziroeda.ai', '1');
  first = project.doc;
  for (const doc of project.designs.slice(1)) {
    const other = await read(doc);
    if (other) await load(other);
  }
  // the first is loaded last: the home screen lists the newest first
  const id = await load(project);
  open = true;
  const uid = (await cloudIdentityOf(id))?.uid;
  return uid ? `/p/${uid}` : undefined;
}

let report = (): void => {};

/** The page says how its open editors report what they hold. */
export function beforeSave(flush: () => void): void {
  report = flush;
}

const disk = projects(
  post,
  (project) => DisplayErrorMessage(`NOT SAVED to disk: "${project}" was not opened from a folder by this app. It is kept in this window only.`),
  writer,
  () => report(),
);

async function post(doc: string, changed: Change[]): Promise<Record<string, string> | undefined> {
  try {
    const answer = await fetch(`/api/save?doc=${encodeURIComponent(doc)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: changed }),
    });
    const body = await answer.json();
    if (!answer.ok) throw new Error(body.error);
    window.dispatchEvent(new CustomEvent('rocket:saved', { detail: { files: body.saved } }));
    return body.written;
  } catch (error) {
    DisplayErrorMessage(`NOT SAVED to disk: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

/** An edit the editor reports in `project`. */
export function noteChange(name: string, text: string, project: string): void {
  if (open) disk.note(project, name, text);
}

// ZIRO reports every sheet as it opens it, rewritten in its own layout: that is not an edit of the person's
function asEditorWrites(sheet: string): string | undefined {
  try {
    return serializeSchematic(readSchematic(parse(sheet)));
  } catch {
    return undefined; // cannot tell, so it counts as unsaved
  }
}

/** A project's files with edits that are not on disk. */
function pending(doc: string): string[] {
  const book = disk.book(doc);
  if (!book) return [];
  return [...book.unsaved].filter(([name, text]) => waiting(book, name, text, asEditorWrites)).map(([name]) => name);
}

/** Closing the window: every project with edits is saved, and no other file is touched. */
async function saveAll(): Promise<void> {
  for (const doc of docs) {
    const book = disk.book(doc);
    if (!book || !pending(doc).length) continue;
    // what ZIRO only rewrote in its own layout is no edit: it stays as it is on disk
    for (const [name, text] of book.unsaved) if (!waiting(book, name, text, asEditorWrites)) book.unsaved.delete(name);
    await disk.save(doc, []);
  }
}

// the digital sheets were drawn again from the Verilog (eeschema/yosys/open.ts), in the project being served
window.addEventListener('rocket:redrawn', (event) => disk.redrawn(first, (event as CustomEvent<{ files: string[] }>).detail.files));

// Approve covers the first project and reads 'schematic': null while it has not been read from disk
reportUnsaved('schematic', () => (open && disk.book(first) ? pending(first) : null), saveAll);
reportUnsaved('other projects', () => [...docs].filter((doc) => doc !== first).flatMap(pending));

/** A Save in `project`, the one open in the window. */
export function saveToDisk(files: readonly File[], project: string): void {
  if (open) void disk.save(project, files);
}

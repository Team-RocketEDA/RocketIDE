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
import '../../../server/watch_page.js';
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
  if (!open) return;
  if (disk.book(project)?.redrawn.has(name)) {
    if (name === absorbing) held.set(name, text);
    else void keep(project, name, text);
  }
  else disk.note(project, name, text);
}

/** What this window held for each redrawn sheet, last time it was looked at. */
const held = new Map<string, string | undefined>();
let copies = 0;
/** What the Verilog's pins made of a sheet: not the person's work, so never copied aside. */
const ours = new Map<string, string | undefined>();
/** Sheets the pins went onto, written along with the drawn ones. */
const pinnedSheets = new Set<string>();
let absorbing: string | null = null;

window.addEventListener('rocket:pinned', (event) => {
  const { sheet, inner } = (event as CustomEvent<{ sheet: string | null; inner: string | null }>).detail;
  if (sheet) pinnedSheets.add(sheet);
  absorbing = inner;
  report();
  absorbing = null;
  if (inner) ours.set(inner, disk.book(first)?.redrawn.has(inner) ? held.get(inner) : disk.book(first)?.reported.get(inner));
});

/** A drawn sheet is not written from this window; anything else it holds for one goes into a new file. */
async function keep(doc: string, name: string, text: string): Promise<void> {
  if (held.get(name) === text) return;
  held.set(name, text);
  const copy = name.replace(/\.kicad_sch$/, `.kept-window-${Date.now()}-${copies++}.kicad_sch`);
  if (await post(doc, [{ name: copy, text, base: undefined }]))
    window.dispatchEvent(new CustomEvent('rocket:note', { detail: `What this window had in ${name} is kept as ${copy}.` }));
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
window.addEventListener('rocket:redrawn', (event) => {
  const { files } = (event as CustomEvent<{ files: string[] }>).detail;
  report();
  const book = disk.book(first);
  if (!book) return;
  const work = pending(first).filter((name) => files.includes(name) && book.reported.get(name) !== ours.get(name));
  for (const name of files) held.set(name, book.reported.get(name) ?? asEditorWrites(book.onDisk.get(name) ?? ''));
  disk.redrawn(first, files);
  for (const name of work) {
    const text = held.get(name);
    held.delete(name);
    if (text !== undefined) void keep(first, name, text);
  }
  // the sheets the new pins went onto, which held nothing unsaved of the person's: written now, with the drawn ones
  for (const name of pinnedSheets) void disk.only(first, name);
  pinnedSheets.clear();
});

// What someone else wrote on disk is shown, where this window holds nothing of the person's for it.
type Changed = { name: string; version: string | null };
window.addEventListener('rocket:files', (event) => void reload((event as CustomEvent<{ files: Changed[] }>).detail.files));

async function reload(changed: Changed[]): Promise<void> {
  const names = changed.filter((f) => f.version && /\.kicad_(sch|pcb)$/.test(f.name) && !f.name.includes('.kept-')).map((f) => f.name);
  const book = disk.book(first);
  if (!names.length || !book) return;
  const project = await read(first);
  if (!project) return;
  report();
  const mine = pending(first);
  for (const { name, text } of project.files) {
    // a drawn sheet is the generator's: it is not written from this window, and it keeps its old drawing here
    if (!names.includes(name) || book.redrawn.has(name) || book.onDisk.get(name) === text) continue;
    if (mine.includes(name)) {
      // the base stays as it was, so a Save of this file is refused rather than written over the change
      window.dispatchEvent(new CustomEvent('rocket:note', { detail: `${name} changed on disk. Your unsaved edits are kept; it was not reloaded.` }));
      continue;
    }
    if (name.endsWith('.kicad_pcb')) showBoard(name, text);
    else show(name, text);
  }
}

// The board editor takes a change itself; one that is not there yet is told when it has read its board.
const boards = new Map<string, string>();
window.addEventListener('rocket:board-ready', () => {
  for (const [name, text] of [...boards]) showBoard(name, text);
});
function showBoard(name: string, text: string): void {
  const board = { name, text, open: false };
  window.dispatchEvent(new CustomEvent('rocket:board', { detail: board }));
  if (!board.open) return void boards.set(name, text);
  boards.delete(name);
  disk.fresh(first, name, text);
}

/** Changes no editor has been there to take yet. */
const later = new Map<string, string>();
window.addEventListener('rocket:sheet-ready', () => {
  for (const [name, text] of [...later]) show(name, text);
});

/** Hands a sheet to the editor. It is the base of a Save only once the editor is seen to hold it. */
function show(name: string, text: string): void {
  const sheet = { file: name, text, open: false };
  window.dispatchEvent(new CustomEvent('rocket:sheet', { detail: sheet }));
  if (!sheet.open) return void later.set(name, text);
  later.delete(name);
  setTimeout(() => {
    report();
    if (disk.book(first)?.reported.get(name) === asEditorWrites(text)) disk.fresh(first, name, text);
  }, 1500);
}

// Approve covers the first project and reads 'schematic': null while it has not been read from disk
reportUnsaved('schematic', () => (open && disk.book(first) ? pending(first) : null), saveAll);
reportUnsaved('other projects', () => [...docs].filter((doc) => doc !== first).flatMap(pending));

/** A Save in `project`, the one open in the window. */
export function saveToDisk(files: readonly File[], project: string): void {
  if (open) void disk.save(project, files);
}

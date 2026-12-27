// SPDX-License-Identifier: GPL-3.0-or-later
// What each project holds against its folder. A Save writes the open project's files and no other's:
// sheets of two projects may have the same name. Kept apart from the page so that test.mjs can check it.
import type { writer as Writer, Written } from '../../../server/writes.js';

/** The files a Save writes. */
export const WRITTEN = /\.kicad_(sch|pcb|pro)$/;

/** A file with what it held when last read or written: the server refuses to write over another text. */
export type Change = Written & { base: string | undefined };

export type Book = {
  /** what each file held when it was last read or written */
  onDisk: Map<string, string>;
  /** changes the editor has reported but not written: a sheet off screen is in no Save of its own */
  unsaved: Map<string, string>;
  /** the last text the editor reported for each file */
  reported: Map<string, string>;
  /** what the editor had reported when a Save wrote the file: its Save writes another format */
  saved: Map<string, string>;
  /** files the generator wrote itself since they were read: this window's copy is old and is not written */
  redrawn: Set<string>;
  write: (files: Written[]) => Promise<void>;
};

/** The browser's store of one project (ZIRO's projectStore), as far as reading a folder into it needs. */
export type Store<F extends { name: string }> = {
  list: (id: string) => Promise<readonly { name: string }[] | null>;
  remove: (id: string, name: string) => Promise<unknown>;
  update: (id: string, files: F[]) => Promise<void>;
};

/**
 * Of the files a Save writes, the store holds what the folder holds. ZIRO's update only merges by name, so
 * a board left from another folder with the same project name would open here, and be saved here. Other
 * files (custom rules, a project symbol library) exist only in the store, so they are left there.
 */
export async function mirror<F extends { name: string }>(store: Store<F>, id: string, files: F[]): Promise<void> {
  const wanted = new Set(files.map((f) => f.name));
  for (const { name } of (await store.list(id)) ?? []) if (!wanted.has(name) && WRITTEN.test(name)) await store.remove(id, name);
  await store.update(id, files);
}

/**
 * Whether the editor holds something for this file that the folder does not. `asEditorWrites` puts a
 * sheet on disk in the form the editor reports one it was given.
 */
export function waiting(book: Pick<Book, 'onDisk' | 'saved'>, name: string, text: string, asEditorWrites: (sheet: string) => string | undefined): boolean {
  const disk = book.onDisk.get(name);
  if (!WRITTEN.test(name) || disk === text || book.saved.get(name) === text) return false;
  return !(disk !== undefined && name.endsWith('.kicad_sch') && asEditorWrites(disk) === text);
}

/**
 * `post` writes one project's files and gives what the folder holds now, or nothing if it wrote nothing.
 * `refused` is told of a Save in a project that did not come from disk. `report` makes the editors note
 * what they hold: they are up to a second behind, and a Save must not be recorded ahead of them.
 */
export function projects(
  post: (project: string, files: Change[]) => Promise<Record<string, string> | undefined>,
  refused: (project: string) => void,
  writer: typeof Writer,
  report: () => void = () => {},
) {
  const books = new Map<string, Book>();
  let toldOf = '';
  let reporting = false;

  function read(project: string, files: Written[]): void {
    const onDisk = new Map(files.map((f) => [f.name, f.text]));
    const unsaved = new Map<string, string>();
    const reported = new Map<string, string>();
    const saved = new Map<string, string>();
    const redrawn = new Set<string>();
    const send = async (given: Written[]): Promise<void> => {
      const changed = given.filter((f) => WRITTEN.test(f.name) && onDisk.get(f.name) !== f.text);
      if (!changed.length) return;
      const written = await post(project, changed.map((f) => ({ ...f, base: onDisk.get(f.name) })));
      if (!written) return;
      for (const f of changed) {
        onDisk.set(f.name, written[f.name] ?? f.text);
        saved.delete(f.name); // the file changed: what matched it before no longer does
        // written, so no longer waiting: the server may have put settings back, so the two texts can differ
        if (unsaved.get(f.name) === f.text) unsaved.delete(f.name);
      }
    };
    // one Save arrives once for every sheet: gathered and sent together
    books.set(project, { onDisk, unsaved, reported, saved, redrawn, write: writer(() => [], send) });
  }

  return {
    read,
    book: (project: string): Book | undefined => books.get(project),
    /** An edit the editor made in `project`, not yet saved. */
    note(project: string, name: string, text: string): void {
      if (books.get(project)?.redrawn.has(name)) return;
      books.get(project)?.unsaved.set(name, text);
      books.get(project)?.reported.set(name, text);
    },
    /** The Verilog's sheets were drawn again on disk. One stale file would have the whole Save refused. */
    redrawn(project: string, names: readonly string[]): void {
      const book = books.get(project);
      for (const name of names) {
        book?.redrawn.add(name);
        book?.unsaved.delete(name);
      }
    },
    /** Writes one file's waiting text and nothing else: the sheet the generator's own change went onto. */
    async only(project: string, name: string): Promise<void> {
      const book = books.get(project);
      const text = book?.unsaved.get(name);
      if (book && text !== undefined) await book.write([{ name, text }]);
    },
    /** The window takes `text`, which someone else wrote to the file, as its own copy. */
    fresh(project: string, name: string, text: string): void {
      const book = books.get(project);
      if (!book) return;
      book.onDisk.set(name, text);
      for (const held of [book.unsaved, book.reported, book.saved]) held.delete(name);
      book.redrawn.delete(name);
    },
    /** A Save in `project`: its files handed over, with those of its own still waiting. */
    save(project: string, files: readonly Written[]): Promise<void> {
      const book = books.get(project);
      if (!book) {
        // one Save comes once for every sheet: said once
        if (toldOf !== project) {
          toldOf = project;
          queueMicrotask(() => (toldOf = ''));
          refused(project);
        }
        return Promise.resolve();
      }
      // asked once for the many calls of one Save, and not for the close dialog's, which names no file
      if (files.length && !reporting) {
        reporting = true;
        queueMicrotask(() => (reporting = false));
        report();
      }
      for (const f of files) if (!book.redrawn.has(f.name)) book.unsaved.set(f.name, f.text);
      // taken now: a report that arrives while the files are on their way is not part of them
      const held = files.map((f) => [f, book.reported.get(f.name)] as const);
      return book.write([...book.unsaved].map(([name, text]) => ({ name, text }))).then(() => {
        for (const [f, report] of held) if (report !== undefined && book.onDisk.get(f.name) === f.text) book.saved.set(f.name, report);
      });
    },
  };
}

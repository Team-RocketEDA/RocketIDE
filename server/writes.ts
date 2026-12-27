// SPDX-License-Identifier: MIT
// What a write from the two editors carries. Kept apart from the page so that test.mjs can check it.

export type Written = { name: string; text: string };

/**
 * One press of Save reaches the page once for every sheet: the calls of one moment are gathered and sent
 * together, one batch after another. Only a Save takes the unsaved files along. A settings dialog
 * (`saving` false) writes its own files and nothing else.
 */
export function writer(unsaved: () => Written[], send: (files: Written[]) => Promise<void>) {
  let gathering: Map<string, string> | undefined;
  let savePressed = false;
  let sent = Promise.resolve();
  return (files: Written[], saving = true): Promise<void> => {
    savePressed ||= saving;
    if (!gathering) {
      gathering = new Map();
      const earlier = sent; // a save compares with what the one before it wrote
      sent = new Promise((done) => setTimeout(done, 100))
        .then(() => earlier)
        .then(async () => {
          const all = gathering as Map<string, string>;
          if (savePressed) for (const f of unsaved()) if (!all.has(f.name)) all.set(f.name, f.text);
          gathering = undefined;
          savePressed = false;
          if (all.size) await send([...all].map(([name, text]) => ({ name, text })));
        });
    }
    // .kicad_prl is one person's view settings, not part of the design: it is not written
    for (const f of files) if (!f.name.endsWith('.kicad_prl')) gathering.set(f.name, f.text);
    return sent;
  };
}

/**
 * The board editor hands over files of its own besides the board: the project file (design rules, net
 * classes), custom rules, libraries. None is written, since both editors of a design share the project
 * file, and `lost` is told so. A plain Save also hands over its view settings, right after the board and in
 * the same turn: those are not a change the user made.
 */
export function boardEditor(save: (board: string) => void, lost: () => void) {
  let savingBoard = false;
  return {
    onSaveBoard(board: string) {
      savingBoard = true;
      queueMicrotask(() => (savingBoard = false));
      save(board);
    },
    onPersistFiles(files: { name: string }[]) {
      if (!savingBoard && files.some((f) => !f.name.endsWith('.kicad_prl'))) lost();
    },
  };
}

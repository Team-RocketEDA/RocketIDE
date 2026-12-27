// SPDX-License-Identifier: MIT
// What each window holds that is not in its file. Approve reads it; closing the window asks about it.
type Source = { list: () => string[] | null; save?: () => Promise<void> };
const sources = new Map<string, Source>();

/** `list` gives the file names with edits not written, or null when the window cannot tell. */
export function reportUnsaved(name: string, list: Source['list'], save?: Source['save']): () => void {
  sources.set(name, { list, save });
  return () => void sources.delete(name);
}

declare global {
  interface Window {
    rocketUnsaved?: () => Record<string, string[] | null>;
    rocketSave?: () => Promise<void>;
    /** Set by the IC Layout page: undoes what KLayout holds that is not in the file. */
    rocketDiscardLayout?: () => Promise<void>;
  }
}

window.rocketUnsaved = () => Object.fromEntries([...sources].map(([name, { list }]) => [name, list()]));
/** Writes what every window holds. What could not be written stays listed by rocketUnsaved. */
window.rocketSave = async () => {
  for (const { save } of sources.values()) await save?.().catch((error) => console.error(error));
};
// a browser (--web) can only warn; the desktop window asks before it gets here
window.addEventListener('beforeunload', (event) => {
  if ([...sources.values()].some(({ list }) => list()?.length)) event.preventDefault();
});

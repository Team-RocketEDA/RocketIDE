// SPDX-License-Identifier: MIT
// The page's end of the one watcher (server/watch.mjs). Editors listen on the window for
// 'rocket:files': detail.files is [{name, version}], name relative to the open project,
// version null for a file that is gone. No editor watches or polls by itself.
if (typeof window !== 'undefined' && window.EventSource) {
  new EventSource('/watch').onmessage = (event) =>
    window.dispatchEvent(new CustomEvent('rocket:files', { detail: JSON.parse(event.data) }));
}

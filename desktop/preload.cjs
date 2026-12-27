// SPDX-License-Identifier: MIT
// The app window's one addition from the desktop: a small button at the right end of the editor's top
// toolbar, left of the chat button (in the title row where a window has no toolbar), that says where the
// approval stands and opens the Approve dialog. The page is given no function at
// all, and a browser has no preload, so no button. Approving happens in the dialog and in the main
// process (src/approve/main.cjs).
"use strict";

const { ipcRenderer } = require("electron");

/** The words on the button for what the main process says, and the colour of its edge. */
function face(standing) {
  if (standing === "not approved") return ["Not approved", "var(--muted)"];
  if (standing.startsWith("approved by ")) return ["Approved", "var(--green)"];
  if (standing.startsWith("CHANGED")) return ["CHANGED", "var(--amber)"];
  return [standing, "var(--red)"]; // no project yet, or the record cannot be read
}

window.addEventListener("DOMContentLoaded", () => {
  const button = document.createElement("button");
  button.id = "rocket-approval";
  button.type = "button";
  button.dataset.tbx = ""; // the toolbar keeps room for it (common/tool/action_toolbar.tsx)
  Object.assign(button.style, {
    height: "18px",
    padding: "0 10px",
    font: "12px/14px system-ui, sans-serif",
    color: "var(--text)",
    background: "var(--raised)",
    border: "1px solid var(--muted)",
    borderRadius: "4px",
    cursor: "pointer",
  });
  button.addEventListener("click", () => {
    button.blur(); // so a later Space or Enter is the editor's, not this button's
    ipcRenderer.invoke("rocket-approve:open");
  });
  const show = async () => {
    const standing = await ipcRenderer.invoke("rocket-approve:state");
    if (!standing) return;
    const [words, colour] = face(standing);
    button.textContent = words;
    button.title = `Approval of the chip project: ${standing}. Click to approve.`;
    button.style.borderColor = colour;
    button.style.color = colour === "var(--muted)" ? "var(--text)" : colour;
  };
  // In the toolbar of the editor on screen, as KiCad's own buttons are (docs/IDE-SHELL.md). A window
  // with no toolbar (the Project Manager) keeps it in the title row.
  const place = () => {
    // a hidden editor keeps its toolbars laid out (visibility), so having a place is not being seen
    const bar = [...document.querySelectorAll(".ze-toolbar.horizontal")].find((e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    const home = bar || document.documentElement; // outside the page's own root, which redraws itself
    if (button.parentElement === home) return;
    Object.assign(
      button.style,
      bar
        ? { position: "static", right: "", top: "", zIndex: "", order: "98", marginLeft: "auto", marginRight: "6px", alignSelf: "center", flex: "none" }
        : { position: "fixed", right: "44px", top: "1px", zIndex: "2147483647", marginLeft: "", marginRight: "" }, // the chat button has the corner
    );
    home.append(button);
    window.dispatchEvent(new Event("resize")); // the toolbar lays its tools out again
  };
  place();
  setInterval(place, 300);
  show();
  setInterval(show, 2000);
});

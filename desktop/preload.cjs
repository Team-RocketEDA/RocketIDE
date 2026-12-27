// SPDX-License-Identifier: MIT
// The app window's one addition from the desktop: a small button in the title row, left of the chat
// button, that says where the approval stands and opens the Approve dialog. The page is given no function at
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
  Object.assign(button.style, {
    position: "fixed",
    right: "44px", // the chat button has the corner
    top: "1px", // the title row, empty here in every window
    zIndex: "2147483647",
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
  document.documentElement.append(button); // outside the page's own root, which redraws itself
  show();
  setInterval(show, 2000);
});

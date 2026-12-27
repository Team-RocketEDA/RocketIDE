// SPDX-License-Identifier: MIT
// The Approve dialog: fills dialog.html with what the main process lists, and passes on the name.
"use strict";

const { ipcRenderer } = require("electron");

const $ = (id) => document.getElementById(id);

function items(id, texts) {
  $(id).replaceChildren(
    ...texts.map((text) => {
      const item = document.createElement("li");
      item.textContent = text;
      return item;
    }),
  );
}

function say(text) {
  $("refusal").textContent = text;
  $("refusal").hidden = !text;
}

async function show() {
  const list = await ipcRenderer.invoke("rocket-approve:list");
  const { state } = list;
  const when = state.approved_at ? new Date(state.approved_at).toLocaleString() : "";
  $("title").textContent = `Approve ${list.title}`;
  $("state").textContent =
    state.state === "approved"
      ? `Approved by ${state.approver}, ${when}`
      : state.state === "changed"
        ? `Changed since approval by ${state.approver}, ${when}: ${state.changed.join(", ")}`
        : "Not approved";
  $("state").className = state.state === "changed" ? "bad" : "";
  $("count").textContent = `${list.files.length} files, exactly as they are on disk`;
  items("files", list.files);
  const missing = list.not_covered.map((name) => (name === "sims" ? "Test results: none are part of this approval" : name));
  items("missing", missing.length ? missing : ["Nothing: every part of the project has files here"]);
  items("open", list.open);
  say(list.refusal ?? "");
  $("ok").disabled = Boolean(list.refusal);
}

window.addEventListener("DOMContentLoaded", () => {
  $("close").addEventListener("click", () => window.close());
  window.addEventListener("keydown", (event) => event.key === "Escape" && window.close());
  $("ok").addEventListener("click", async () => {
    const answer = await ipcRenderer.invoke("rocket-approve:approve", $("approver").value);
    if (answer.ok) window.close();
    else if (answer.message) say(answer.message);
  });
  show().catch((error) => say(`Cannot list the files: ${error.message}`));
});

// @ts-check
// SPDX-License-Identifier: MIT
// Approve, in the desktop window's main process: a small dialog of our own and a native confirm a
// person answers. The app's page and its servers have no way to approve. The button that shows where
// the project stands and opens the dialog is drawn by the desktop's preload (desktop/preload.cjs):
// a native menu bar costs the window nearly all its frames on an Intel GPU, so there is none.
"use strict";

const path = require("node:path");
const approvals = require("./approvals.cjs");
const project = require("./project.cjs");
const theme = require("../../designer/src/rocket/theme.cjs");

/** @param {string} message */
const no = (message) => ({ ok: false, message });

/**
 * @param {any} window the app's window
 * @param {{ folder: string, layout?: string, layoutPort: number, sims?: string, simsPort?: number }} where
 * @param {any} [electron] stubbed in tests
 */
function install(window, where, electron = require("electron")) {
  const { BrowserWindow, dialog, ipcMain } = electron;
  const folder = path.resolve(where.folder);
  /** @type {any} */
  let box = null;
  /** The list the dialog shows: exactly this is what gets approved.
   * @type {ReturnType<typeof approvals.shown> | null} */
  let listed = null;
  /** The open items it shows. @type {string[]} */
  let items = [];

  // read each time: rocket.json can change while the window is open
  const layoutNow = () => where.layout ?? project.gdsOf(folder);
  const tabNow = () => project.tab(folder, layoutNow(), where.sims);
  /** What a local server says, or null if it does not answer. @param {string} url @returns {Promise<any>} */
  const ask = (url) =>
    fetch(url, { signal: AbortSignal.timeout(3000) })
      .then((answer) => (answer.ok ? answer.json() : null))
      .catch(() => null);
  const simsNow = () => (where.simsPort ? ask(`http://127.0.0.1:${where.simsPort}/info?tab=chip`) : null);

  async function refusalNow() {
    const empty = project.nothing(layoutNow());
    if (empty) return empty;
    const late = new Promise((done) => setTimeout(done, 3000, null));
    const page = await Promise.race([
      window.webContents.executeJavaScript("window.rocketUnsaved ? window.rocketUnsaved() : null").catch(() => null),
      late,
    ]);
    return project.refusal(page, layoutNow() ? await ask(`http://127.0.0.1:${where.layoutPort}/api/info`) : { unsaved: [] }, await simsNow());
  }

  async function list() {
    const tab = tabNow();
    const shown = approvals.shown(folder, tab);
    listed = project.nothing(layoutNow()) ? { ...shown, files: [] } : shown; // no layout: no file is offered
    // what the example's test results say a person should know; they say nothing of another project
    const note = project.isExample(folder) ? (await simsNow())?.note : "";
    items = [...(typeof note === "string" && note ? [note] : []), ...tab.open];
    return {
      title: tab.title,
      files: listed.files.map((file) => file.path),
      not_covered: listed.not_covered,
      open: items,
      state: approvals.status(folder, tab),
      refusal: await refusalNow(),
    };
  }

  /** @param {unknown} name */
  async function record(name) {
    const approver = String(name || "").trim();
    if (!approver) return no("Type your name first.");
    const seen = listed;
    if (!seen?.files.length) return no(project.nothing(layoutNow()) ?? "Nothing to approve: there is no file.");
    const before = await refusalNow();
    if (before) return no(before);
    const tab = tabNow();
    if (approvals.changed(seen.files, approvals.shown(folder, tab).files).length) {
      return no("A file changed since this list was made. Close this and press Approve again.");
    }
    const answer = await dialog.showMessageBox(box, {
      type: "warning",
      title: "RocketEDA",
      message: `Approve ${tab.title} as ${approver}?`,
      detail: `${seen.files.length} files, as listed, exactly as they are on disk.\n\nOpen items:\n${items.map((item) => `- ${item}`).join("\n")}`,
      buttons: ["Cancel", "Approve"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (answer.response !== 1) return no("");
    // an agent can edit while the box is open
    const after = await refusalNow();
    if (after) return no(`Not approved. ${after}`);
    try {
      approvals.approve(folder, tabNow(), approver, seen);
    } catch (error) {
      return no(`Not approved: ${error instanceof Error ? error.message : error}`);
    }
    return { ok: true, message: "" };
  }

  function openBox() {
    if (box) return box.focus();
    box = new BrowserWindow({
      parent: window, // on top of it, but not modal: everything is checked again at the confirm
      width: 640,
      height: 720,
      backgroundColor: theme.background,
      title: "Approve",
      webPreferences: {
        preload: path.join(__dirname, "dialog-preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    box.removeMenu();
    box.webContents.on("dom-ready", () => void box?.webContents.insertCSS(theme.css)); // the page's CSP allows no stylesheet
    // never another page in this window: not a link dropped on it, not an address
    box.webContents.on("will-navigate", (/** @type {any} */ event) => event.preventDefault());
    box.on("closed", () => {
      box = null;
      listed = null;
    });
    box.loadFile(path.join(__dirname, "dialog.html"));
  }

  /** Only our own dialog may ask. @param {any} event */
  const ours = (event) => Boolean(box && event.senderFrame && event.senderFrame === box.webContents.mainFrame);
  ipcMain.handle("rocket-approve:list", (/** @type {any} */ event) => (ours(event) ? list() : null));
  ipcMain.handle("rocket-approve:approve", (/** @type {any} */ event, /** @type {unknown} */ name) =>
    ours(event) ? record(name) : no("Not allowed."),
  );

  // The app window's button: it can ask where the project stands and open the dialog, nothing more.
  // Only the window's own page, never a frame inside it.
  const button = (/** @type {any} */ event) =>
    Boolean(event.senderFrame && event.senderFrame === window.webContents.mainFrame);
  ipcMain.handle("rocket-approve:state", (/** @type {any} */ event) =>
    button(event) ? project.standing(folder, layoutNow(), where.sims) : null,
  );
  ipcMain.handle("rocket-approve:open", (/** @type {any} */ event) => void (button(event) && openBox()));
}

module.exports = { install };

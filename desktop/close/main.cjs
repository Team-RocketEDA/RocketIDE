// @ts-check
// SPDX-License-Identifier: MIT
// Closing the desktop window with unsaved edits asks Save / Discard / Cancel, as KiCad does. The page
// says what it holds (approve/unsaved.ts); the layout editor is asked and saved over its own socket.
"use strict";

/** How long after an edit an editor has reported it: ZIRO's editors wait about a second. */
const SETTLE = 1500;

/** @template T @param {Promise<T>} promise @param {number} ms @returns {Promise<T | undefined>} */
const within = (promise, ms) => Promise.race([promise, new Promise((done) => setTimeout(done, ms, undefined))]);
const pause = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));

/**
 * @param {any} window the app's window
 * @param {{ layoutPort: number }} where
 * @param {any} [electron] stubbed in tests
 * @param {{ settle?: number, patience?: number }} [times]
 */
function install(window, where, electron = require("electron"), times = {}) {
  const { dialog } = electron;
  const settle = times.settle ?? SETTLE;
  const patience = times.patience ?? 15000;
  const layout = `127.0.0.1:${where.layoutPort}`;

  /** undefined when the page does not answer. @param {string} code */
  const inPage = (code) => within(window.webContents.executeJavaScript(code).catch(() => undefined), patience);

  /**
   * Empty when nothing listens (nothing there to save); null when it cannot be told: a layout editor
   * that is slow, or answers something else, may well hold unsaved work.
   * @returns {Promise<string[] | null>}
   */
  const layoutUnsaved = () =>
    fetch(`http://${layout}/api/info`, { signal: AbortSignal.timeout(3000) })
      .then(async (answer) => {
        const names = answer.ok ? (await answer.json()).unsaved : null;
        return Array.isArray(names) ? names : null;
      })
      .catch((error) => (error?.cause?.code === "ECONNREFUSED" ? [] : null));

  /** Names with edits not written; null when the page does not answer. @returns {Promise<string[] | null>} */
  async function unsaved() {
    // ZIRO's editors report an edit about a second late, a large board later still. Its own flush,
    // run when a page is hidden, makes both report now.
    const page = await inPage('window.dispatchEvent(new PageTransitionEvent("pagehide")), window.rocketUnsaved ? window.rocketUnsaved() : {}');
    if (page === undefined) return null;
    const drawn = Object.values(page).flatMap((list) => list ?? []);
    const held = await layoutUnsaved();
    if (held) return [...new Set([...drawn, ...held])]; // the page and the server name the same file
    return drawn.length ? [...drawn, "IC layout: it does not answer, so it cannot tell"] : null;
  }

  /** The layout editor's own Save, as its page sends it. */
  async function saveLayout() {
    // Node's WebSocket takes headers; the server answers only its own origin
    const socket = new WebSocket(`ws://${layout}/ws`, /** @type {any} */ ({ headers: { Origin: `http://${layout}` } }));
    const opened = new Promise((done) => {
      socket.onopen = () => done(true);
      socket.onerror = () => done(false);
    });
    if (await within(opened, 3000)) {
      socket.send(JSON.stringify({ msg: "save" }));
      for (let tries = 0; tries < 30 && (await layoutUnsaved())?.length; tries++) await pause(100);
    }
    socket.close();
  }

  async function close() {
    await pause(settle);
    const names = await unsaved();
    if (names?.length === 0) return window.destroy();
    const ask = names
      ? { message: "Save changes before closing?", detail: names.join("\n"), buttons: ["Save", "Discard", "Cancel"], cancelId: 2 }
      : { message: "The app does not answer: it cannot tell whether there are unsaved edits.", buttons: ["Cancel", "Close anyway"], cancelId: 0 };
    const { response } = await dialog.showMessageBox(window, { type: "warning", title: "RocketEDA", defaultId: 0, noLink: true, ...ask });
    const choice = ask.buttons[response];
    if (choice === "Discard" || choice === "Close anyway") return window.destroy();
    if (choice !== "Save") return;
    await inPage("window.rocketSave ? window.rocketSave() : null");
    if ((await layoutUnsaved())?.length !== 0) await saveLayout();
    const left = await unsaved();
    if (left?.length === 0) return window.destroy();
    await dialog.showMessageBox(window, {
      type: "error",
      title: "RocketEDA",
      message: "Not everything was saved. The window stays open.",
      detail: left ? left.join("\n") : "The app does not answer.",
      buttons: ["OK"],
    });
  }

  let closing = false;
  window.on("close", (/** @type {any} */ event) => {
    // destroy() below does not come back here
    event.preventDefault();
    if (closing) return;
    closing = true;
    close().finally(() => (closing = false));
  });
}

module.exports = { install };

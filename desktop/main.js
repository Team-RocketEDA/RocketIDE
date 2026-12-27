// @ts-check
// SPDX-License-Identifier: MIT
// The desktop window: ZIRO's app is the whole window. It reaches this machine and nothing else.
"use strict";

const path = require("node:path");
const { app, BrowserWindow, Menu, dialog } = require("electron");

const address = process.env.ROCKET_URL || "http://127.0.0.1:8270/";

/** @param {string} url */
const local = (url) => {
  try {
    const at = new URL(url);
    return at.hostname === "127.0.0.1" || ["data:", "blob:", "devtools:"].includes(at.protocol);
  } catch {
    return false;
  }
};

// Its browser store (ZIRO's own copy of the projects, the open view, panels) lives with the working
// copy, so `app/ziro/run --reset` throws it away too: the store merges, and would bring old files back.
if (!app.commandLine.hasSwitch("user-data-dir"))
  app.setPath("userData", path.resolve(__dirname, "../work/window"));

app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!local(url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null); // no reload or close keys to lose an edit with
  const window = new BrowserWindow({
    width: 1920,
    height: 1080,
    backgroundColor: require("../designer/src/rocket/theme.cjs").background,
    title: "RocketEDA",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"), // the approval button, and nothing for the page
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.maximize();
  const { session } = window.webContents;
  session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] }, (details, done) =>
    done({ cancel: !local(details.url) }),
  );
  session.setPermissionRequestHandler((_contents, permission, allow) => allow(permission.startsWith("clipboard")));
  window.on("page-title-updated", (event) => event.preventDefault());
  window.webContents.on("will-prevent-unload", (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: "warning",
      message: "There are unsaved edits. Close anyway and lose them?",
      buttons: ["Keep editing", "Close and lose them"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice === 1) event.preventDefault();
  });
  require("./close/main.cjs").install(window, { layoutPort: Number(process.env.ROCKET_LAYOUT_PORT || 8271) });
  // Approve. Only this window can open its dialog, so a browser cannot approve.
  const repo = path.resolve(__dirname, "..");
  const folder = process.env.ROCKET_PROJECT || path.join(repo, "work/chip"); // as run
  require("../agent/approve/main.cjs").install(window, {
    folder,
    layout: require("../agent/approve/project.cjs").gdsOf(folder),
    layoutPort: Number(process.env.ROCKET_LAYOUT_PORT || 8271),
    sims: path.join(repo, "work/sims"),
    simsPort: Number(process.env.ROCKET_SIMS_PORT || 8272),
  });
  window.loadURL(address);
});

app.on("window-all-closed", () => app.quit());

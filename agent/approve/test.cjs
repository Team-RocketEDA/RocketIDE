// SPDX-License-Identifier: MIT
// node --test app/ziro/src/approve/test.cjs   (throwaway projects only; never a real one)
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const approvals = require("./approvals.cjs");
const project = require("./project.cjs");
const { install } = require("./main.cjs");

function throwaway() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rocket-approve-"));
  const folder = path.join(root, "chip");
  const layout = path.join(root, "work/waveform_gen.gds");
  fs.mkdirSync(path.join(folder, "source"), { recursive: true });
  fs.mkdirSync(path.join(folder, "approvals"));
  fs.mkdirSync(path.dirname(layout));
  for (const name of ["top.kicad_sch", "dac.kicad_sch", "top.kicad_pro", "source/gen.v", "source/code-map.json", "approvals/old.json"])
    fs.writeFileSync(path.join(folder, name), "{}");
  fs.writeFileSync(path.join(folder, "top.kicad_prl"), "view settings");
  fs.writeFileSync(layout, "layout");
  return { root, folder, layout };
}

const saved = { schematic: [], code: [] };
const clean = { unsaved: [], checking: false };

test("covers drawings, code and layout; an edit shows as changed since approval", () => {
  const { folder, layout } = throwaway();
  assert.equal(project.standing(folder, layout), "not approved");
  const seen = approvals.shown(folder, project.tab(folder, layout));
  assert.deepEqual(seen.files.map((file) => file.path), [
    "dac.kicad_sch",
    "top.kicad_pro",
    "top.kicad_sch",
    "../work/waveform_gen.gds",
    "source/code-map.json",
    "source/gen.v",
  ]);
  assert.deepEqual(seen.not_covered, ["sims"]);
  approvals.approve(folder, project.tab(folder, layout), "Test Person", seen);
  assert.equal(project.standing(folder, layout), "approved by Test Person");
  for (const file of [path.join(folder, "dac.kicad_sch"), path.join(folder, "source/gen.v"), layout]) {
    const before = fs.readFileSync(file);
    fs.writeFileSync(file, "different");
    assert.equal(project.standing(folder, layout), "CHANGED since approval");
    fs.writeFileSync(file, before);
  }
  fs.writeFileSync(path.join(folder, "new.kicad_sch"), "{}");
  assert.equal(project.standing(folder, layout), "CHANGED since approval");
});

test("covers the test results once there are any, and an approval sees a new run", () => {
  const { root, folder, layout } = throwaway();
  const sims = path.join(root, "sims");
  assert.deepEqual(approvals.shown(folder, project.tab(folder, layout, sims, true)).not_covered, ["sims"]);
  fs.mkdirSync(path.join(sims, "sims"), { recursive: true });
  fs.writeFileSync(path.join(sims, "sims/chip.json"), "first run");
  const seen = approvals.shown(folder, project.tab(folder, layout, sims, true));
  assert.deepEqual(seen.not_covered, []);
  approvals.approve(folder, project.tab(folder, layout, sims, true), "Test Person", seen);
  fs.writeFileSync(path.join(sims, "sims/chip.json"), "second run");
  assert.equal(project.standing(folder, layout, sims, true), "CHANGED since approval");
});

test("a project of one's own lists its own results and open points, never the example's", () => {
  const { root, folder, layout } = throwaway();
  const sims = path.join(root, "sims");
  fs.mkdirSync(path.join(sims, "sims"), { recursive: true });
  fs.writeFileSync(path.join(sims, "sims/chip.json"), "the example's run");
  const before = project.tab(folder, path.join(folder, "layout/none.gds"), sims);
  assert.deepEqual([before.sims.files, before.layout.files], [[], []]);
  assert.deepEqual(before.open, ["No design rule or netlist check has run on this project."]);
  fs.mkdirSync(path.join(folder, "out"));
  fs.writeFileSync(path.join(folder, "out/check.json"), JSON.stringify([
    { title: "Design rules (DRC)", verdict: "PASS" }, { title: "Layout matches its netlist (LVS)", verdict: "FAIL" },
  ]));
  const after = project.tab(folder, layout, sims);
  assert.deepEqual(after.sims.files, ["out/check.json"]);
  assert.deepEqual(after.open, ["Layout matches its netlist (LVS): FAIL"]);
});

test("a result made from other files than today's is open as outdated", () => {
  const { folder } = throwaway();
  const layout = path.join(folder, "layout/chip.gds");
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  };
  write("rocket.json", '{"gds": "layout/chip.gds"}');
  write("layout/chip.gds", "gds");
  write("netlist/chip.pnl.v", "net");
  write("source/bench/tb.v", "module tb;");
  const sha = (name) => createHash("sha256").update(fs.readFileSync(path.join(folder, name))).digest("hex");
  const inputs = { gds: sha("layout/chip.gds"), netlist: sha("netlist/chip.pnl.v"), "source/gen.v": sha("source/gen.v"), "source/bench/tb.v": sha("source/bench/tb.v") };
  write("out/check.json", JSON.stringify([{ title: "Design rules (DRC)", verdict: "PASS", inputs }]));
  const open = () => project.tab(folder, layout).open;
  assert.deepEqual(open(), []);
  for (const name of ["source/gen.v", "source/bench/tb.v", "layout/chip.gds", "netlist/chip.pnl.v"]) {
    const was = fs.readFileSync(path.join(folder, name), "utf8");
    write(name, "changed");
    assert.deepEqual(open(), ["Design rules (DRC): outdated"], name);
    write(name, was);
  }
  // a build started after the check: what was checked is no longer what the build says
  write("out/stages.json", '{"run": "r2", "stages": []}');
  fs.utimesSync(path.join(folder, "out/check.json"), new Date(1000), new Date(1000));
  assert.deepEqual(open(), ["Design rules (DRC): outdated"]);
});

test("a chip with no layout has nothing to approve; with one it has", () => {
  const { folder, layout } = throwaway();
  const missing = path.join(folder, "layout/none.gds");
  assert.equal(project.nothing(missing), "Nothing to approve: there is no layout yet. Build the chip first.");
  assert.equal(project.nothing(layout), null);
  assert.equal(project.nothing(""), null); // a board has no GDS to wait for
});

test("refuses unsaved edits, a check in flight and silence", () => {
  assert.equal(project.refusal(saved, clean), null);
  assert.equal(project.refusal({ schematic: [] }, clean), null); // the Code window was never opened
  assert.match(project.refusal({ schematic: ["dac.kicad_sch"], code: [] }, clean), /dac\.kicad_sch/);
  assert.match(project.refusal({ schematic: [], code: ["source/gen.v"] }, clean), /source\/gen\.v/);
  assert.match(project.refusal(saved, { unsaved: ["waveform_gen.gds"] }), /waveform_gen\.gds/);
  assert.match(project.refusal(saved, { unsaved: [], checking: true }), /checked/);
  assert.match(project.refusal(null, clean), /schematic/);
  assert.match(project.refusal({ schematic: null }, clean), /schematic/); // the project never opened
  assert.match(project.refusal(saved, null), /layout/);
  assert.match(project.refusal(saved, clean, { checking: true }), /sims are still running/);
  assert.equal(project.refusal(saved, clean, null), null); // the results server is optional
});

test("the desktop records only what its own dialog showed and a person confirmed", async (t) => {
  const { folder, layout } = throwaway();
  const info = http.createServer((_request, response) => response.end(JSON.stringify(clean)));
  await new Promise((done) => info.listen(0, "127.0.0.1", done));

  let page = saved;
  let answer = { response: 0 };
  let whileAsking = () => {};
  let asked = 0;
  const handlers = {};
  const closed = [];
  const frame = {};
  const boxEvents = {};
  const appFrame = {};
  let opened = 0;
  const window = {
    webContents: { executeJavaScript: async () => page, mainFrame: appFrame },
    on: (_name, made) => closed.push(made),
  };
  const electron = {
    BrowserWindow: function () {
      opened++;
      const webContents = { mainFrame: frame, on: (name, made) => (boxEvents[name] = made) };
      return { webContents, removeMenu() {}, on() {}, loadFile() {}, focus() {} };
    },
    dialog: {
      showMessageBox: async (_box, options) => {
        asked++;
        assert.equal(options.defaultId, 0); // Cancel
        whileAsking();
        return answer;
      },
    },
    ipcMain: { handle: (name, made) => (handlers[name] = made) },
  };
  install(window, { folder, layout, layoutPort: info.address().port }, electron);
  t.after(() => {
    closed.forEach((done) => done());
    info.close();
  });
  const list = () => handlers["rocket-approve:list"]({ senderFrame: frame });
  const approve = (name, senderFrame = frame) => handlers["rocket-approve:approve"]({ senderFrame }, name);
  const records = () => fs.readdirSync(path.join(folder, "approvals")).filter((name) => name.startsWith("chip-"));

  const state = (senderFrame = appFrame) => handlers["rocket-approve:state"]({ senderFrame });
  const press = (senderFrame = appFrame) => handlers["rocket-approve:open"]({ senderFrame });
  assert.equal(await state(), "not approved");
  assert.match((await approve("Test Person")).message, /Not allowed/); // no dialog is open
  assert.equal(await state({}), null); // a frame inside the page is told nothing
  press({});
  assert.equal(opened, 0, "only the app window's own page opens the dialog");
  press();
  assert.equal(opened, 1);
  assert.match((await handlers["rocket-approve:approve"]({ senderFrame: appFrame }, "Test Person")).message, /Not allowed/);
  let stopped = false;
  boxEvents["will-navigate"]({ preventDefault: () => (stopped = true) });
  assert.ok(stopped, "the dialog window never goes to another page");
  assert.match((await approve("Test Person", {})).message, /Not allowed/); // another frame
  assert.equal((await list()).files.length, 6);

  assert.match((await approve("  ")).message, /name/);
  page = { schematic: ["dac.kicad_sch"], code: [] };
  assert.match((await approve("Test Person")).message, /Save first: dac\.kicad_sch/);
  page = saved;
  assert.equal(asked, 0);

  assert.deepEqual(await approve("Test Person"), { ok: false, message: "" }); // cancelled
  answer = { response: 1 };
  whileAsking = () => (page = { schematic: ["top.kicad_sch"], code: [] });
  assert.match((await approve("Test Person")).message, /Not approved\. Save first/);
  page = saved;
  whileAsking = () => fs.writeFileSync(path.join(folder, "source/gen.v"), "edited");
  assert.match((await approve("Test Person")).message, /source\/gen\.v/);
  whileAsking = () => {};
  assert.match((await approve("Test Person")).message, /changed since this list/);
  assert.deepEqual(records(), []);

  await list();
  assert.deepEqual(await approve("Test Person"), { ok: true, message: "" });
  assert.equal(records().length, 1);
  const record = JSON.parse(fs.readFileSync(path.join(folder, "approvals", records()[0]), "utf8"));
  assert.deepEqual(Object.keys(record), ["schema", "tab", "approver", "approver_kind", "approved_at", "files", "not_covered"]);
  assert.equal(record.approver, "Test Person");
  assert.equal(record.approver_kind, "person");
  assert.equal(await state(), "approved by Test Person");
});

test("the desktop's approval finds the chip's GDS from rocket.json by itself", async (t) => {
  const { folder } = throwaway();
  fs.writeFileSync(path.join(folder, "rocket.json"), JSON.stringify({ type: "chip", gds: "layout/top.gds" }));
  fs.mkdirSync(path.join(folder, "layout"));
  fs.writeFileSync(path.join(folder, "layout/top.gds"), "layout");
  const handlers = {};
  const frame = {};
  const closed = [];
  const window = { webContents: { executeJavaScript: async () => saved, mainFrame: {} }, on: (_name, made) => closed.push(made) };
  const electron = {
    BrowserWindow: function () {
      return { webContents: { mainFrame: frame, on() {} }, removeMenu() {}, on() {}, loadFile() {}, focus() {} };
    },
    dialog: {},
    ipcMain: { handle: (name, made) => (handlers[name] = made) },
  };
  install(window, { folder, layoutPort: 1 }, electron);
  t.after(() => closed.forEach((done) => done()));
  handlers["rocket-approve:open"]({ senderFrame: window.webContents.mainFrame });
  const listed = await handlers["rocket-approve:list"]({ senderFrame: frame });
  assert.ok(listed.files.includes("layout/top.gds"), listed.files.join(", "));
  // not built (yet, or gone): the window offers no file and says why, and Approve records nothing
  fs.rmSync(path.join(folder, "layout/top.gds"));
  const empty = await handlers["rocket-approve:list"]({ senderFrame: frame });
  assert.deepEqual(empty.files, []);
  assert.match(empty.refusal, /no layout yet/);
  const answered = await handlers["rocket-approve:approve"]({ senderFrame: frame }, "Test Person");
  assert.match(answered.message, /no layout yet/);
});

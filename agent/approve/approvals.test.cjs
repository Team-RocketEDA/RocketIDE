// node --test app/shell/approvals.test.js   (throwaway designs only; never a real one)
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const approvals = require("./approvals.cjs");

function throwaway() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rocketeda-test-"));
  fs.mkdirSync(path.join(dir, "sch"));
  fs.writeFileSync(path.join(dir, "sch/top.kicad_sch"), "(kicad_sch)");
  fs.writeFileSync(path.join(dir, "chip.gds"), "layout");
  const tab = {
    id: "chip",
    title: "Chip",
    schematic: { files: ["sch"] },
    layout: { files: ["chip.gds"] },
    sims: { note: "not run", files: ["sims/chip.json"] },
  };
  return { dir, tab };
}

test("approves what is shown and names what it does not cover", () => {
  const { dir, tab } = throwaway();
  assert.equal(approvals.status(dir, tab).state, "none");
  approvals.approve(dir, tab, "Test Person", approvals.shown(dir, tab));
  const status = approvals.status(dir, tab);
  assert.equal(status.state, "approved");
  assert.deepEqual(status.not_covered, ["sims"]);
});

test("an edit, a new sheet or a new result shows as changed since approval", () => {
  for (const file of ["chip.gds", "sch/dac.kicad_sch", "sims/chip.json"]) {
    const { dir, tab } = throwaway();
    approvals.approve(dir, tab, "Test Person", approvals.shown(dir, tab));
    fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), "different");
    assert.deepEqual(approvals.status(dir, tab).changed, [file]);
    assert.equal(approvals.status(dir, tab).state, "changed");
  }
});

test("refuses a file edited between showing and confirming, and an empty name", () => {
  const { dir, tab } = throwaway();
  const seen = approvals.shown(dir, tab);
  assert.throws(() => approvals.approve(dir, tab, "  ", seen), /name/);
  fs.writeFileSync(path.join(dir, "chip.gds"), "edited");
  assert.throws(() => approvals.approve(dir, tab, "Test Person", seen), /chip\.gds/);
  assert.equal(approvals.latest(dir, "chip"), null);
});

test("refuses unsaved edits (naming the file), a check in flight and a silent page", () => {
  const ok = { pane: "layout", info: { unsaved: [], checking: false } };
  assert.equal(approvals.refusal([ok]), null);
  const unsaved = { pane: "schematic", info: { unsaved: ["top.kicad_sch"] } };
  assert.match(approvals.refusal([ok, unsaved]), /top\.kicad_sch/);
  assert.match(approvals.refusal([{ pane: "layout", info: { unsaved: [], checking: true } }]), /checked/);
  assert.match(approvals.refusal([{ pane: "layout", info: null }]), /does not answer/);
});

test("a drawing that never reported is not taken as saved", () => {
  const drawing = { url: "http://127.0.0.1:1/", turn: "yes" };
  const tab = {
    id: "board",
    title: "Board",
    schematic: drawing,
    layout: { url: "http://127.0.0.1:2/", dirty: "http://127.0.0.1:2/api" },
    sims: { url: "http://127.0.0.1:3/" },
  };
  assert.deepEqual(approvals.unconfirmed(tab, {}), ["schematic"]);
  assert.deepEqual(approvals.unconfirmed(tab, { schematic: [] }), []);
});

test("a saved source file shows as changed since approval, and is listed once", () => {
  const { dir, tab } = throwaway();
  fs.mkdirSync(path.join(dir, "source"));
  fs.writeFileSync(path.join(dir, "source/top.v"), "module top; endmodule");
  const full = { ...tab, sims: { files: ["source/top.v"] }, code: { files: ["source/top.v"] } };
  const seen = approvals.shown(dir, full);
  assert.equal(seen.files.filter((file) => file.path === "source/top.v").length, 1);
  approvals.approve(dir, full, "Test Person", seen);
  fs.writeFileSync(path.join(dir, "source/top.v"), "module top; wire a; endmodule");
  assert.deepEqual(approvals.status(dir, full).changed, ["source/top.v"]);
});

test("the chip's approval covers the GDS the IC Layout editor writes, and refuses its unsaved edits", () => {
  const project = require("./project.cjs");
  const { dir } = throwaway();
  fs.writeFileSync(path.join(dir, "rocket.json"), JSON.stringify({ type: "chip", gds: "layout/top.gds" }));
  fs.mkdirSync(path.join(dir, "layout"));
  fs.writeFileSync(path.join(dir, "layout/top.gds"), "layout");
  const gds = project.gdsOf(dir);
  assert.equal(gds, path.join(dir, "layout/top.gds"));
  approvals.approve(dir, project.tab(dir, gds), "Test Person", approvals.shown(dir, project.tab(dir, gds)));
  assert.match(project.standing(dir, gds), /approved by/);
  fs.writeFileSync(gds, "another layout");
  assert.equal(project.standing(dir, gds), "CHANGED since approval");

  // what the IC Layout page reports counts even when the layout server says it holds nothing
  assert.match(project.refusal({ schematic: [], layout: [gds] }, { unsaved: [] }, {}), /top\.gds/);
  assert.equal(project.refusal({ schematic: [], layout: [] }, { unsaved: [] }, {}), null);
  assert.ok(project.refusal({ schematic: [], layout: [] }, null, {}), "a silent layout server is not saved");
  assert.ok(project.refusal(null, null, {}), "a silent page is not saved");
});

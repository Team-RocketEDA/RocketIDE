// @ts-check
// SPDX-License-Identifier: MIT
// What an approval of the new app's chip project covers, and what is still open. No Electron here.
// The record, its refusals and "changed since approval" are the old app's: app/shell/approvals.js.
"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const approvals = require("./approvals.cjs");

const DRAWING = /\.kicad_(sch|pcb|pro|dru|sym|wks)$|^(fp|sym)-lib-table$/;
const SOURCE = /\.(v|sv|py)$|^code-map\.json$/; // what the Code window opens
const NOT_THE_DESIGN = new Set(["approvals", "node_modules", "build", "__pycache__"]);

// The example `run` sets up: only it has the shared simulation results and these open points.
const EXAMPLES = ["work/chip", "examples/chip"].map((name) => path.resolve(__dirname, "../..", name));

/** @param {string} project */
const isExample = (project) => EXAMPLES.includes(path.resolve(project));

/** @param {string} file @returns {string | null} */
function sha(file) {
  try {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

/** The sha256 of the Verilog a result was made from, testbenches included (chipflow/build.py).
 * @param {string} project */
function verilog(project) {
  return Object.fromEntries(
    ["source", "source/bench"].flatMap((folder) => {
      const full = path.join(project, folder);
      return fs.existsSync(full)
        ? fs.readdirSync(full).filter((f) => f.endsWith(".v")).map((f) => [`${folder}/${f}`, sha(path.join(full, f))])
        : [];
    }),
  );
}

/** Says whether a recorded check was made from other files than today's, as the layout view does
 * (klayout/server/viewport.py build_results). @param {string} project */
function outdatedIn(project) {
  const written = (/** @type {string} */ name) => fs.statSync(path.join(project, name), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const beforeBuild = written("out/check.json") < written("out/stages.json"); // a later build has run since
  const layout = gdsOf(project);
  const gds = layout ? sha(layout) : null;
  const netlist = layout ? sha(path.join(project, "netlist", `${path.parse(layout).name}.pnl.v`)) : null;
  const source = verilog(project);
  return (/** @type {{ inputs?: Record<string, string | null> }} */ check) => {
    if (beforeBuild) return true;
    const inputs = check.inputs ?? {};
    if (!Object.keys(inputs).length) return false; // nothing was checked: its verdict says so
    const then = Object.keys(inputs).filter((name) => name.startsWith("source/"));
    return (
      inputs.gds !== gds ||
      inputs.netlist !== netlist ||
      (then.length > 0 && (then.length !== Object.keys(source).length || then.some((name) => inputs[name] !== source[name])))
    );
  };
}

/** What this project's own checks left open. @param {string} project @returns {string[]} */
function ownOpen(project) {
  try {
    const checks = JSON.parse(fs.readFileSync(path.join(project, "out/check.json"), "utf8"));
    const outdated = outdatedIn(project);
    return checks.flatMap((c) => {
      const state = outdated(c) ? "outdated" : c.verdict;
      return state === "PASS" ? [] : [`${c.title}: ${state}`];
    });
  } catch {
    return ["No design rule or netlist check has run on this project."];
  }
}

const OPEN = [
  "No simulation here is extracted from the layout.",
  "In the schematic the digital gates are named blocks, and the wires from them to the converter are in no source file.",
  "The analog layout misses its switch band.",
  "The sine replay is above its error bound (recorded result).",
  "The digital and analog halves are not one chip yet.",
  "The IC layout covered here is the digital half only.",
];

/** The chip's GDS, the file the IC Layout editor writes: the project's rocket.json names it.
 * Empty for a board project, which has none; never throws, so the window always opens.
 * @param {string} project */
function gdsOf(project) {
  try {
    const gds = JSON.parse(fs.readFileSync(path.join(project, "rocket.json"), "utf8")).gds;
    return typeof gds === "string" && gds ? path.resolve(project, gds) : "";
  } catch {
    return "";
  }
}

/** The sentence for a chip whose layout is not built, or null. An approval of the rest would read as one of the chip.
 * @param {string} layout the GDS the project names, "" for a board */
const nothing = (layout) =>
  layout && !fs.existsSync(layout) ? "Nothing to approve: there is no layout yet. Build the chip first." : null;

/** @param {string} project the KiCad project's folder @param {string} layout the GDS the layout editor writes
 * @param {string} [sims] the folder the simulations keep the example's results in */
function tab(project, layout, sims, example = isExample(project)) {
  const results = (
    example ? (sims ? ["sims/chip.json", "recorded"].map((name) => path.join(sims, name)) : [])
      : ["out/check.json", "out/stages.json"].map((name) => path.join(project, name))
  ).filter((full) => fs.existsSync(full));
  const names = approvals
    .expand(project)
    .map((full) => path.relative(project, full))
    .filter((name) => !name.split(path.sep).some((part) => NOT_THE_DESIGN.has(part)));
  return {
    id: "chip",
    title: "Chip",
    schematic: { files: names.filter((name) => DRAWING.test(path.basename(name))) },
    layout: { files: layout && fs.existsSync(layout) ? [path.relative(project, layout)] : [] },
    sims: { files: results.map((full) => path.relative(project, full)) },
    code: { files: names.filter((name) => SOURCE.test(path.basename(name))) },
    open: example ? OPEN : ownOpen(project),
  };
}

/** Why the project cannot be approved now, or null. Silence is never "saved".
 * @param {Record<string, string[] | null> | null} page what the app's window says is unsaved
 * @param {{ unsaved?: string[], checking?: boolean } | null} layout the layout editor's /api/info
 * @param {{ checking?: boolean } | null} [sims] the simulations' /info; not running is not a reason to wait */
function refusal(page, layout, sims) {
  const schematic = page?.schematic;
  return approvals.refusal([
    { pane: "schematic", info: Array.isArray(schematic) ? { unsaved: schematic } : null },
    // the Code window says nothing until it has been opened: then it has no edits
    { pane: "code", info: page ? { unsaved: page.code ?? [] } : null },
    // the layout server must answer; what the IC Layout page holds is added to what it says
    {
      pane: "layout",
      info: Array.isArray(layout?.unsaved) ? { unsaved: [...(page?.layout ?? []), ...layout.unsaved], checking: layout.checking } : null,
    },
    { pane: "sims", info: sims ?? {} },
  ]);
}

/** One line for where the project stands.
 * @param {string} project @param {string} layout @param {string} [sims] @param {boolean} [example] */
function standing(project, layout, sims, example = isExample(project)) {
  try {
    if (!fs.existsSync(project)) return "no project yet";
    const now = approvals.status(project, tab(project, layout, sims, example));
    if (now.state === "none") return "not approved";
    if (now.state === "changed") return "CHANGED since approval";
    return `approved by ${now.approver}`;
  } catch {
    return "cannot be read";
  }
}

module.exports = { tab, refusal, standing, gdsOf, isExample, nothing };

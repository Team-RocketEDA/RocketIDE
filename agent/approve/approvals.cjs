// @ts-check
// Approvals: who, when and the SHA-256 of every file shown, kept beside the design.
// No shell imports, so this is testable with plain `node --test`.
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const PANES = ["schematic", "layout", "sims", "code"];

/**
 * `approver_kind` is missing from records written before it was added.
 *
 * @typedef {{ url?: string, note?: string, files?: string[], dirty?: string, turn?: string }} Pane
 * @typedef {{ id: string, title: string, schematic: Pane, layout: Pane, sims: Pane, code: Pane, open?: string[] }} Tab
 * @typedef {{ name: string, tabs: Tab[] }} Design
 * @typedef {{ path: string, sha256: string }} FileHash
 * @typedef {{ schema: 1, tab: string, approver: string, approver_kind?: "person", approved_at: string,
 *             files: FileHash[], not_covered: string[] }} Approval
 */

/** @param {string} dir @returns {Design} */
function load(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, "design.json"), "utf8"));
}

/** Files under a path, sorted; a file is itself. A missing path is an error.
 * @param {string} full @returns {string[]} */
function expand(full) {
  if (!fs.statSync(full).isDirectory()) return [full];
  return fs
    .readdirSync(full, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith("."))
    .flatMap((entry) => expand(path.join(full, entry.name)))
    .sort();
}

/** What an approval of this tab would cover right now.
 * @param {string} dir @param {Tab} tab
 * @returns {{ files: FileHash[], not_covered: string[] }} */
function shown(dir, tab) {
  /** @type {FileHash[]} */
  const files = [];
  /** @type {string[]} */
  const not_covered = [];
  const seen = new Set(); // the sources are under both the code and the simulation pane
  for (const name of PANES) {
    const pane = tab[/** @type {"schematic"} */ (name)];
    if (!pane) continue;
    let found = [];
    try {
      found = (pane.files || []).flatMap((file) => expand(path.resolve(dir, file)));
    } catch {
      found = [];
    }
    if (!found.length) not_covered.push(name);
    for (const full of found.filter((full) => !seen.has(full))) {
      seen.add(full);
      const sha256 = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
      files.push({ path: path.relative(dir, full), sha256 });
    }
  }
  return { files, not_covered };
}

/** The newest approval of a tab, or null.
 * @param {string} dir @param {string} tab @returns {Approval | null} */
function latest(dir, tab) {
  const folder = path.join(dir, "approvals");
  if (!fs.existsSync(folder)) return null;
  const names = fs
    .readdirSync(folder)
    .filter((name) => name.startsWith(`${tab}-`) && name.endsWith(".json"))
    .sort();
  const last = names.at(-1);
  return last ? JSON.parse(fs.readFileSync(path.join(folder, last), "utf8")) : null;
}

/** Paths that differ between two file lists: edited, added or removed.
 * @param {FileHash[]} before @param {FileHash[]} now @returns {string[]} */
function changed(before, now) {
  const old = new Map(before.map((file) => [file.path, file.sha256]));
  const fresh = new Map(now.map((file) => [file.path, file.sha256]));
  return [...new Set([...old.keys(), ...fresh.keys()])]
    .filter((key) => old.get(key) !== fresh.get(key))
    .sort();
}

/** @param {string} dir @param {Tab} tab */
function status(dir, tab) {
  const approval = latest(dir, tab.id);
  if (!approval) return { state: "none" };
  const differ = changed(approval.files, shown(dir, tab).files);
  return {
    state: differ.length ? "changed" : "approved",
    approver: approval.approver,
    approved_at: approval.approved_at,
    changed: differ,
    not_covered: approval.not_covered,
  };
}

/** Why a tab cannot be approved now, or null. `answers` is what each pane that can
 * hold edits says about itself: null means it did not answer.
 * @param {{ pane: string, info: { unsaved?: string[], checking?: boolean } | null }[]} answers
 * @returns {string | null} */
function refusal(answers) {
  for (const { pane, info } of answers) {
    if (!info) return `Cannot tell whether the ${pane} is saved: its page does not answer.`;
    if (info.unsaved?.length) return `Save first: ${info.unsaved.join(", ")} has edits that are not in the file.`;
    if (info.checking) return `Wait: the ${pane} ${pane === "sims" ? "are still running" : "is still being checked"}.`;
  }
  return null;
}

/** Drawing panes that have never said whether they are saved. Silence is not
 * "saved": the person has to say so themselves.
 * @param {Tab} tab @param {Record<string, string[]>} told @returns {string[]} */
function unconfirmed(tab, told) {
  return PANES.filter((name) => {
    const pane = tab[/** @type {"schematic"} */ (name)] || {};
    return pane.url && pane.turn && !pane.dirty && !told[name];
  });
}

/** Write an approval of exactly `seen`. Refuses if a file moved on since it was shown.
 * @param {string} dir @param {Tab} tab @param {string} approver
 * @param {{ files: FileHash[], not_covered: string[] }} seen @param {Date} [when] */
function approve(dir, tab, approver, seen, when = new Date()) {
  if (!approver.trim()) throw new Error("an approval needs a name");
  if (!seen.files.length) throw new Error("there is no file to approve");
  const now = shown(dir, tab);
  const differ = changed(seen.files, now.files);
  if (differ.length) throw new Error(`changed while you were confirming: ${differ.join(", ")}`);
  /** @type {Approval} */
  const record = {
    schema: 1,
    tab: tab.id,
    approver: approver.trim(),
    approver_kind: "person", // only a person approves (docs/DIRECTION.md)
    approved_at: when.toISOString(),
    files: seen.files,
    not_covered: seen.not_covered,
  };
  const folder = path.join(dir, "approvals");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${tab.id}-${record.approved_at.replaceAll(":", "-")}.json`);
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
  return file;
}

module.exports = { load, expand, shown, latest, changed, status, refusal, unconfirmed, approve };

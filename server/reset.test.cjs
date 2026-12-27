// SPDX-License-Identifier: MIT
// node --test app/ziro/reset.test.cjs
// --reset, run in a throwaway copy of the layout it works on (uv and the layout's python are stand-ins),
// so the test never deletes anybody's working copy.
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("--reset deletes app/work/ziro and never a ROCKET_PROJECT folder", (t) => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rocket-reset-")));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const put = (name, text, mode) => {
    const file = path.join(repo, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: mode || 0o644 });
    return file;
  };
  const run = put("app/ziro/run", fs.readFileSync(path.join(__dirname, "run"), "utf8"), 0o755);
  put("bin/uv", "#!/bin/sh\n", 0o755);
  put("demo/layout/.venv/bin/python", `#!/bin/sh\n: > "${repo}/chips-ran"\n`, 0o755);
  const reset = (project) =>
    spawnSync(run, ["--reset"], {
      encoding: "utf8",
      timeout: 60000, // asks nothing: a question would hang here
      input: "",
      env: { ...process.env, PATH: `${repo}/bin:${process.env.PATH}`, ROCKET_PORT: "8580", ROCKET_LAYOUT_PORT: "8581", ROCKET_SIMS_PORT: "8582", ROCKET_PROJECT: project },
    });
  const fill = () => ["app/work/ziro/chip/approvals/chip-1.json", "app/work/ziro/window/store"].map((name) => put(name, "x"));

  const mine = put("mine/approvals/chip-1.json", "mine");
  const [record, store] = fill();
  const done = reset(path.join(repo, "mine"));
  assert.equal(done.status, 0, done.stderr);
  assert.ok(!fs.existsSync(record) && !fs.existsSync(store));
  assert.equal(fs.readFileSync(mine, "utf8"), "mine");

  // named inside what reset deletes, or around it, directly or through a link: refused, nothing deleted
  const kept = fill();
  fs.symlinkSync(path.join(repo, "app/work/ziro/chip"), path.join(repo, "link"));
  for (const named of ["app/work/ziro/chip", "app/work/ziro", "app", "link"]) {
    const refused = reset(path.join(repo, named));
    assert.equal(refused.status, 1, named);
    assert.match(refused.stderr, /Nothing deleted/);
    assert.ok(kept.every((file) => fs.existsSync(file)), named);
  }

  // the same for what reset writes (chips.py and uv), also where a link in there leads to the project
  fs.rmSync(path.join(repo, "chips-ran"), { force: true });
  put("elsewhere/waveform_gen.gds", "mine");
  fs.mkdirSync(path.join(repo, "demo/layout/work"), { recursive: true });
  fs.symlinkSync(path.join(repo, "elsewhere/waveform_gen.gds"), path.join(repo, "demo/layout/work/waveform_gen.gds"));
  for (const named of ["demo/layout/work", "demo/layout", "demo/layout/originals", "demo/layout/.venv/lib", "elsewhere"]) {
    const refused = reset(path.join(repo, named));
    assert.equal(refused.status, 1, named);
    assert.match(refused.stderr, /Nothing deleted/);
    assert.ok(kept.every((file) => fs.existsSync(file)), named);
    assert.ok(!fs.existsSync(path.join(repo, "chips-ran")), named);
  }
});

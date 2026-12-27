// SPDX-License-Identifier: MIT
// node --test app/ziro/ports.test.cjs   (starts nothing: run stops at a taken port; reset runs on a copy)
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

test("run stops on a port somebody else holds", async (t) => {
  const run = path.resolve(__dirname, "run");
  const ports = { ROCKET_PORT: 8570, ROCKET_LAYOUT_PORT: 8571, ROCKET_SIMS_PORT: 8572 };
  for (const [variable, port] of Object.entries(ports)) {
    await t.test(`${variable} taken`, async () => {
      const foreign = net.createServer((socket) => socket.destroy()); // not even a web server
      await new Promise((done, failed) => foreign.once("error", failed).listen(port, "127.0.0.1", done));
      try {
        // --reset too: it must not delete the working copy under a running app
        for (const how of ["--web", "--reset"]) {
          const child = spawn(run, [how], { env: { ...process.env, ...ports }, timeout: 60000 });
          let said = "";
          child.stderr.on("data", (chunk) => (said += chunk));
          const code = await new Promise((done) => child.on("close", done));
          assert.equal(code, 1, said);
          assert.match(said, new RegExp(`port ${port} .*already in use.*${variable}`));
        }
      } finally {
        foreign.close();
      }
    });
  }
});

test("reset deletes only what a start makes", async (t) => {
  // a copy of run in a throwaway checkout, with uv and the layout's python doing nothing
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "rocket-reset-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const inside = (...parts) => path.join(repo, ...parts);
  fs.mkdirSync(inside("app/ziro"), { recursive: true });
  fs.copyFileSync(path.resolve(__dirname, "run"), inside("app/ziro/run"));
  fs.mkdirSync(inside("demo/layout/.venv/bin"), { recursive: true });
  fs.mkdirSync(inside("bin"));
  for (const stub of ["bin/uv", "demo/layout/.venv/bin/python"]) fs.writeFileSync(inside(stub), "#!/bin/sh\n", { mode: 0o755 });

  const own = ["chip", "board", "sims", "window"];
  const work = (name) => inside("app/work/ziro", name);
  const fill = () => [...own, "named"].forEach((name) => fs.mkdirSync(work(`${name}/kept`), { recursive: true }));
  const reset = async (project) => {
    const env = { ...process.env, PATH: `${inside("bin")}:${process.env.PATH}`, ROCKET_PROJECT: project };
    Object.assign(env, { ROCKET_PORT: "8570", ROCKET_LAYOUT_PORT: "8571", ROCKET_SIMS_PORT: "8572" });
    const child = spawn(inside("app/ziro/run"), ["--reset"], { env, timeout: 60000 });
    let said = "";
    child.stderr.on("data", (chunk) => (said += chunk));
    return { code: await new Promise((done) => child.on("close", done)), said };
  };

  for (const project of ["", work("named")]) {
    fill();
    const { code, said } = await reset(project);
    assert.equal(code, 0, said);
    assert.deepEqual(fs.readdirSync(work(".")), ["named"]);
    assert.ok(fs.existsSync(work("named/kept")));
  }
  fill();
  fs.symlinkSync(work("board"), inside("link"));
  for (const project of [work("chip"), work("sims/kept"), inside("link")]) {
    const { code, said } = await reset(project);
    assert.equal(code, 1, said);
    assert.match(said, /--reset deletes/);
    assert.deepEqual(fs.readdirSync(work(".")).sort(), [...own, "named"].sort());
  }
});

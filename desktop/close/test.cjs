// SPDX-License-Identifier: MIT
// node --test app/ziro/src/close/test.cjs   (needs app/ziro/setup; writes nothing into any project)
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const http = require("node:http");
const { install } = require("./main.cjs");

/** A layout editor that only knows /api/info and the save message. */
async function fakeLayout() {
  const layout = { unsaved: [], saves: 0, refuses: false };
  const server = http.createServer((_request, response) => response.end(JSON.stringify({ unsaved: layout.unsaved })));
  server.on("upgrade", (request, socket) => {
    layout.origin = request.headers.origin;
    const accept = crypto.createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on("data", (frame) => {
      if ((frame[0] & 0x0f) !== 1) return socket.end(); // a close frame
      const mask = frame.subarray(2, 6);
      const text = Buffer.from(frame.subarray(6, 6 + (frame[1] & 0x7f)).map((byte, i) => byte ^ mask[i % 4])).toString();
      assert.deepEqual(JSON.parse(text), { type: "cmd", name: "save" });
      layout.saves++;
      if (!layout.refuses) layout.unsaved = [];
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { layout, server, port: server.address().port };
}

test("closing asks Save, Discard or Cancel, and only unsaved work is asked about", async (t) => {
  const { layout, server, port } = await fakeLayout();
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  let page = { schematic: [], code: [], "other projects": [] };
  let pageSaves = true;
  let choose = "Cancel";
  const asked = [];
  let destroyed = 0;
  let close;
  const window = {
    on: (name, made) => name === "close" && (close = made),
    destroy: () => destroyed++,
    webContents: {
      executeJavaScript: async (code) => {
        if (code.includes("rocketSave")) {
          if (pageSaves) page = { schematic: [], code: [], "other projects": [] };
          return null;
        }
        return page;
      },
    },
  };
  const electron = {
    dialog: {
      showMessageBox: async (_window, options) => {
        asked.push(options);
        return { response: Math.max(0, options.buttons.indexOf(choose)) };
      },
    },
  };
  install(window, { layoutPort: port }, electron, { settle: 0, patience: 200 });
  const press = async (ms = 400) => {
    let stopped = false;
    close({ preventDefault: () => (stopped = true) });
    assert.ok(stopped, "the window never closes before the question");
    await new Promise((done) => setTimeout(done, ms));
  };
  const reset = () => ((asked.length = 0), (destroyed = 0));

  await press();
  assert.deepEqual([asked.length, destroyed], [0, 1]); // nothing unsaved: it just closes

  for (const unsaved of ["schematic", "code", "other projects", "layout"]) {
    reset();
    page = { schematic: [], code: [], "other projects": [] };
    layout.unsaved = [];
    if (unsaved === "layout") layout.unsaved = ["chip.gds"];
    else page[unsaved] = ["a-file"];
    choose = "Cancel";
    await press();
    assert.deepEqual(asked[0].buttons, ["Save", "Discard", "Cancel"], unsaved);
    assert.equal(destroyed, 0, `${unsaved}: Cancel keeps the window`);
    choose = "Discard";
    await press();
    assert.equal(destroyed, 1, `${unsaved}: Discard closes`);
    assert.equal(layout.saves, unsaved === "layout" ? 0 : layout.saves, "Discard saves nothing");
  }

  reset();
  layout.saves = 0;
  layout.unsaved = ["chip.gds"];
  page = { schematic: ["top.kicad_sch"], code: ["source/gen.v"], "other projects": [] };
  choose = "Save";
  await press();
  assert.equal(asked[0].detail, "top.kicad_sch\nsource/gen.v\nchip.gds");
  assert.deepEqual([asked.length, destroyed, layout.saves], [1, 1, 1]);
  assert.equal(layout.origin, `http://127.0.0.1:${port}`); // the real server refuses any other

  reset();
  layout.unsaved = ["chip.gds"];
  layout.refuses = true;
  pageSaves = false;
  page = { schematic: ["top.kicad_sch"], code: [] };
  await press(4500); // the layout editor is given 3 s to say it has saved
  assert.equal(destroyed, 0, "what was not saved keeps the window open");
  assert.match(asked[1].message, /Not everything was saved/);
  assert.equal(asked[1].detail, "top.kicad_sch\nchip.gds");

  reset();
  window.webContents.executeJavaScript = () => new Promise(() => {});
  choose = "Cancel";
  await press();
  assert.deepEqual(asked[0].buttons, ["Cancel", "Close anyway"]);
  assert.equal(destroyed, 0);
});

test("an edit an editor has not reported yet is flushed out before the question", async (t) => {
  const { server, port } = await fakeLayout();
  t.after(() => server.close());
  let page = { schematic: [] };
  const asked = [];
  let close;
  let destroyed = 0;
  const window = {
    on: (_name, made) => (close = made),
    destroy: () => destroyed++,
    webContents: {
      // as ZIRO's page: the board editor reports its edit only when it is flushed (on pagehide)
      executeJavaScript: async (code) => (code.includes("pagehide") && (page = { schematic: ["a.kicad_pcb"] }), page),
    },
  };
  const electron = { dialog: { showMessageBox: async (_w, options) => (asked.push(options), { response: 2 }) } };
  install(window, { layoutPort: port }, electron, { settle: 0, patience: 200 });
  close({ preventDefault() {} });
  await new Promise((done) => setTimeout(done, 400));
  assert.equal(destroyed, 0);
  assert.equal(asked[0].detail, "a.kicad_pcb");
});

test("a layout editor that is only slow, or answers nonsense, is never taken as saved", async (t) => {
  let answer = () => {}; // never answers
  const server = http.createServer((_request, response) => answer(response));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  let page = {};
  const asked = [];
  let close;
  let destroyed = 0;
  const window = {
    on: (_name, made) => (close = made),
    destroy: () => destroyed++,
    webContents: { executeJavaScript: async () => page },
  };
  const electron = { dialog: { showMessageBox: async (_w, options) => (asked.push(options), { response: options.cancelId }) } };
  install(window, { layoutPort: server.address().port }, electron, { settle: 0, patience: 200 });
  const press = async (ms) => {
    asked.length = 0;
    close({ preventDefault() {} });
    await new Promise((done) => setTimeout(done, ms));
  };
  await press(3600);
  assert.equal(destroyed, 0);
  assert.deepEqual(asked[0].buttons, ["Cancel", "Close anyway"]);
  answer = (response) => response.writeHead(500).end();
  await press(400);
  assert.deepEqual([destroyed, asked[0].buttons], [0, ["Cancel", "Close anyway"]]);
  page = { schematic: ["top.kicad_sch"] }; // the sheets can still be saved
  await press(400);
  assert.deepEqual(asked[0].buttons, ["Save", "Discard", "Cancel"]);
  assert.match(asked[0].detail, /^top.kicad_sch\nIC layout: .*cannot tell$/);
  server.close();
  server.closeAllConnections(); // nothing listens: nothing there to save
  page = {};
  await press(400);
  assert.deepEqual([destroyed, asked.length], [1, 0]);
});

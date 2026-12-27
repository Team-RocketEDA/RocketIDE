// Every button and menu row of the IC layout editor sends a command something answers, and none is a board's.
//   node --test iclayout/buttons.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const ids = (text, call) => [...text.matchAll(call)].map((found) => found[1]);

const viewport = read('../klayout/src/Viewport.tsx');
const table = viewport.slice(viewport.indexOf('const ACTIONS'), viewport.indexOf('};', viewport.indexOf('const ACTIONS')));
const klayout = ids(table, /^\s*(\w+):/gm);
const frame = read('./pcb_edit_frame_ui.tsx');
const start = frame.indexOf('function onIc(');
const own = ids(frame.slice(start, frame.indexOf('klApi.current?.action(id)', start)), /id === '(\w+)'/g);

const toolbars = ids(read('./toolbars_ic.ts'), /\btool\('(\w+)'/g);
const menus = ids(read('./menubar_ic.ts'), /\brow\('[^']+', '(\w+)'/g);

test('every button and menu row has a command', () => {
  assert.ok(toolbars.length > 20 && menus.length > 15, 'the lists were read');
  const dead = [...new Set([...toolbars, ...menus])].filter((id) => !klayout.includes(id) && !own.includes(id));
  assert.deepEqual(dead, []);
});

test('nothing on the page is for boards', () => {
  const board = /track|via(?!ew)|footprint|zone|ratsnest|route|tune|drill|3d|gerber|updatePcb[^F]|boardSetup|diffPair|netInspector/i;
  assert.deepEqual([...toolbars, ...menus].filter((id) => board.test(id)), []);
});

test('LVS and the close guard see the unsaved layout, not the hidden board', () => {
  assert.match(frame, /<LvsDialog[\s\S]{0,600}?unsaved=\{klState\?\.dirty \?\? false\}/);
  assert.match(frame, /reportUnsaved\(\s*'layout'/);
});

test('both ways into another project ask about unsaved layout edits', () => {
  const app = read('../designer/src/App.tsx');
  assert.equal([...app.matchAll(/window\.rocketUnsaved\?\.\(\)\.layout/g)].length, 2);
});

// SPDX-License-Identifier: MIT
// node --test server/test_watch.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { watchFolder } from './watch.mjs';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rocket-watch-'));
const at = (name) => path.join(folder, name);
for (const name of ['layout', 'node_modules', '.git']) fs.mkdirSync(at(name));
fs.writeFileSync(at('layout/top.gds'), 'one');
const batches = [];
const watcher = watchFolder(folder, (files) => batches.push(files));
after(() => {
  watcher.stop();
  fs.rmSync(folder, { recursive: true, force: true });
});
/** What one action gives within a second. */
async function heard(action) {
  batches.length = 0;
  action();
  await wait(1000);
  return batches.map((files) => files.map((f) => `${f.name}${f.version ? '' : ' gone'}`).sort());
}

test('an outside change arrives within a second, once, also when saved by rename', async () => {
  assert.deepEqual(await heard(() => fs.writeFileSync(at('layout/top.gds'), 'two')), [['layout/top.gds']]);
  assert.deepEqual(await heard(() => (fs.writeFileSync(at('x.tmp'), 'three'), fs.renameSync(at('x.tmp'), at('layout/top.gds')))), [['layout/top.gds']]);
});

test('many quick changes are one event, several files arrive together', async () => {
  const many = await heard(() => {
    for (let i = 0; i < 50; i++) fs.writeFileSync(at('a.v'), `${i}`);
    fs.writeFileSync(at('layout/top.gds'), 'four');
  });
  assert.deepEqual(many, [['a.v', 'layout/top.gds']]);
});

test("the app's own save, an unchanged rewrite and skipped folders are silent; a deletion is told", async () => {
  assert.deepEqual(await heard(() => (watcher.seen(at('a.v'), 'mine'), fs.writeFileSync(at('a.v'), 'mine'))), []);
  assert.deepEqual(await heard(() => fs.writeFileSync(at('a.v'), 'mine')), []);
  assert.deepEqual(await heard(() => (fs.writeFileSync(at('node_modules/x'), '1'), fs.writeFileSync(at('.git/x'), '1'))), []);
  assert.deepEqual(await heard(() => fs.unlinkSync(at('a.v'))), [['a.v gone']]);
});

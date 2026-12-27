// SPDX-License-Identifier: GPL-3.0-or-later
// pnpm -C designer build && node --test qa/build_hosts.test.mjs
// The finished web build names no server of the upstream app: not its domain, not its storage. Its
// credit ("Based on ZiroEDA", a github.com link) and licence files stay.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../designer/dist');
// Bounded repeats: an open one takes minutes on a minified bundle.
const HOSTS =
  /[\w.-]{0,40}ziroeda\.com|ziroeda[\w-]{0,30}\.(pages|vercel)\.(dev|app)|[\w-]{1,60}\.r2\.dev/gi;
const MAYBE = /ziroeda|\.r2\.dev/i; // the cheap look first
const LICENCE = /^(LICEN[CS]E|NOTICE|COPYING|AUTHORS)/i;
const skip = fs.existsSync(path.join(dist, 'index.html'))
  ? false
  : 'no finished build: run `pnpm -C designer build` first';

test('the finished build names no upstream server', { skip }, () => {
  const found = [];
  for (const entry of fs.readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || LICENCE.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    const text = fs.readFileSync(file, 'latin1');
    const hosts = new Set(MAYBE.test(text) ? text.match(HOSTS) : []);
    for (const host of hosts) found.push(`${path.relative(dist, file)}: ${host}`);
  }
  assert.deepEqual(found, []);
});

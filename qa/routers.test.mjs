// Every path a router names exists. Run: node --test qa/routers.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const routers = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '*CONTEXT.md', 'AGENTS.md'], { encoding: 'utf8' })
  .split('\n').filter((file) => file && !file.includes('node_modules'));

test('there are routers to check', () => assert.ok(routers.length >= 12, routers.join(', ')));
for (const router of routers) {
  test(`${router} is short and names only what exists`, () => {
    const text = fs.readFileSync(path.join(root, router), 'utf8');
    assert.ok(text.split('\n').length <= (router === 'CONTEXT.md' ? 61 : 41), 'too long');
    const named = [
      ...[...text.matchAll(/`([\w.-]+(?:\/[\w.-]+)+\/?)`/g)].map((m) => [root, m[1]]),
      ...[...text.matchAll(/\]\(([^)#:]+)\)/g)].map((m) => [path.dirname(path.join(root, router)), m[1]]),
      ...[...text.matchAll(/node --test ([\w./-]+)/g)].map((m) => [root, m[1]]),
    ];
    assert.deepEqual(named.filter(([base, file]) => !fs.existsSync(path.resolve(base, file))).map(([, file]) => file), []);
  });
}

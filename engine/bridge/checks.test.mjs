import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verilogChecks } from './checks.ts';

const answering = (answers) => async (_url, { body }) => ({ ok: true, json: async () => answers[JSON.parse(body).op] });

test('one line per check, with the engine verdict, and the file and line of each finding', async () => {
  const lines = await verilogChecks('source/a.v', answering({
    lint: { verdict: 'FAIL', findings: [{ file: '/p/source/a.v', line: 2, message: 'expected expression' }], log: '' },
    hdl_test: { verdict: 'PASS', findings: [], log: '' },
  }));
  assert.deepEqual(lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, '')), [
    'FAIL lint (rocket-engine)',
    '  a.v:2 expected expression',
    'PASS testbench (rocket-engine)',
  ]);
});

test('an error says why and is never shown as a pass', async () => {
  const lines = await verilogChecks('a.v', async () => { throw new Error('connect refused'); });
  assert.ok(lines.every((l) => !l.includes('PASS')));
  assert.match(lines.join('\n'), /ERROR.*lint[\s\S]*connect refused/);
});

// What the DRC dialog is given for an engine answer.  node --test app/ziro/src/layout/findings.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markers, statusLine } from './findings.ts';

const finding = { rule: 'm1.2', message: 'met1 spacing < 0.14um', layer: 'met1', boxes: [[1000, 2000, 1100, 2200], [0, 0, 10, 10]] };

test('one marker a box, at its middle, y turned down as the editor has it', () => {
  const made = markers({ verdict: 'FAIL', findings: [finding], log: '' });
  assert.deepEqual(made.map((m) => [m.x, m.y, m.layer]), [[1050, -2100, 'met1'], [5, -5, 'met1']]);
  assert.match(made[0].text, /m1\.2.*spacing/);
});
test('a clean PASS has no marker', () => assert.deepEqual(markers({ verdict: 'PASS', findings: [] }), []));
test('ERROR and FAIL without boxes are never an empty, clean-looking list', () => {
  for (const answer of [{ verdict: 'ERROR', log: 'magic: not found' }, { verdict: 'FAIL', findings: [] },
    { verdict: 'FAIL', findings: [{ rule: 'x', message: 'y', boxes: [] }] }, {}, null]) {
    assert.equal(markers(answer).length, 1, JSON.stringify(answer));
    assert.doesNotMatch(statusLine(answer), /PASS/);
  }
  assert.match(markers({ verdict: 'ERROR', log: 'magic: not found' })[0].text, /magic: not found/);
});
test('a PASS that still lists findings is shown with them', () => assert.equal(markers({ verdict: 'PASS', findings: [finding] }).length, 2));

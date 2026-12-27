import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareLayout } from './lvs.ts';

test('layout comparison sends the saved GDS and selected schematic to LVS', async (t) => {
  for (const verdict of ['PASS', 'FAIL']) {
    const findings = verdict === 'FAIL' ? [{ rule: 'lvs_net_mismatch', message: 'Net: net71' }] : [];
    const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ verdict, findings, log: 'report' }));
    const result = await compareLayout('layout/chip.gds', 'source/chip.spice', 'core', false);
    assert.deepEqual(result, { verdict, findings, log: 'report' });
    const [[url, init]] = request.mock.calls.map((call) => call.arguments);
    assert.equal(url, '/engine/run');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(init.body), {
      op: 'lvs', target: 'layout/chip.gds', options: { schematic: 'source/chip.spice', cell: 'core' },
    });
    request.mock.restore();
  }
});

test('unsaved layout is refused and transport errors stay ERROR', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'unavailable' }, { status: 503 }));
  assert.equal((await compareLayout('layout/chip.gds', 'source/chip.spice', '', true)).verdict, 'ERROR');
  assert.equal(request.mock.callCount(), 0);
  assert.equal((await compareLayout('layout/chip.gds', 'source/chip.spice', '', false)).verdict, 'ERROR');
});

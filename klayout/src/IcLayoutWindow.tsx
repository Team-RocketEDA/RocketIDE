// SPDX-License-Identifier: GPL-3.0-or-later
// The IC Layout window: our KLayout editor page (demo/layout), one view of the whole chip.
import { useEffect, useState } from 'react';

declare const __ROCKET_LAYOUT__: string;
const PAGE = __ROCKET_LAYOUT__;

export default function IcLayoutWindow({ active }: { active: boolean }) {
  const [state, setState] = useState<'looking' | 'up' | 'down'>('looking');
  useEffect(() => {
    if (!active || state === 'up') return;
    let stop = false;
    fetch(PAGE, { mode: 'no-cors' })
      .then(() => !stop && setState('up'))
      .catch(() => !stop && setState('down'));
    return () => {
      stop = true;
    };
  }, [active, state]);
  return (
    <div style={{ height: '100%', background: 'var(--bg)', color: 'var(--muted)', display: 'grid', gridTemplateRows: state === 'up' ? 'auto 1fr' : '1fr' }}>
      {state === 'up' ? (
        <>
          <div style={{ padding: '2px 8px', fontSize: 12, background: 'var(--surface)' }}>
            IC layout: the digital half only, so far
          </div>
          <iframe title="IC Layout" src={`${PAGE}?embed=1#edit`} style={{ width: '100%', height: '100%', border: 0 }} />
        </>
      ) : (
        <p style={{ placeSelf: 'center' }}>{state === 'down' ? 'IC layout: the layout editor is not running' : 'IC layout: opening'}</p>
      )}
    </div>
  );
}

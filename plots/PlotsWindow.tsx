// SPDX-License-Identifier: GPL-3.0-or-later
// The plot tab's window. Opened from a plot on the schematic and from the Code window's Run.
import { useEffect, useRef } from 'react';
import { lastRequest, onOpenRequest, type OpenRequest } from '../designer/src/rocket/windows.js';
import type { Spec } from './signals.js';
import { createTab } from './tab.js';

export default function PlotsWindow({ active }: { active: boolean }): JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const tab = useRef<ReturnType<typeof createTab> | null>(null);
  // the request already answered: React mounts twice in development, and one request is one plot
  const answered = useRef<OpenRequest | null | undefined>(undefined);
  useEffect(() => {
    tab.current ??= createTab(host.current!);
    const show = (request: OpenRequest | null) => {
      if (answered.current === request) return;
      answered.current = request;
      const spec = request?.detail as Spec | undefined;
      void tab.current!.open(spec && { ...spec });
    };
    show(lastRequest('plots') ?? null);
    return onOpenRequest((request) => {
      if (request.kind === 'plots') show(request);
    });
  }, []);
  useEffect(() => tab.current?.active(active), [active]);
  return <div ref={host} style={{ height: '100%', width: '100%', overflow: 'hidden' }} />;
}

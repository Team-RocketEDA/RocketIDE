// SPDX-License-Identifier: GPL-3.0-or-later
// The windows RocketEDA adds to ZIRO's app: their tiles, icons, and how one window asks for another.

import './theme.css'; // the launcher and the dock load this file, so the colours come with the app

export type RocketKind = 'iclayout' | 'code' | 'plots';

const svg = (body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">${body}</svg>`)}`;

/** A die with its pads, two metal layers crossing and the vias between them. */
const IC_LAYOUT = svg(
  '<rect width="48" height="48" rx="7" fill="#2b1d4f"/>' +
    '<g fill="#e8b64c">' +
    [8, 21.5, 35].map((x) => `<rect x="${x}" y="3" width="5" height="6" rx="1"/><rect x="${x}" y="39" width="5" height="6" rx="1"/>`).join('') +
    [11, 21.5, 32].map((y) => `<rect x="3" y="${y}" width="6" height="5" rx="1"/><rect x="39" y="${y}" width="6" height="5" rx="1"/>`).join('') +
    '</g><rect x="9" y="9" width="30" height="30" rx="2" fill="#120b26"/>' +
    '<g fill="#46a6ff"><rect x="12" y="13" width="24" height="4"/><rect x="12" y="22" width="24" height="4"/><rect x="12" y="31" width="24" height="4"/></g>' +
    '<g fill="#e05fc0" opacity=".85"><rect x="16" y="11" width="4" height="26"/><rect x="28" y="11" width="4" height="26"/></g>' +
    '<g fill="#fff"><rect x="17" y="14" width="2" height="2"/><rect x="29" y="23" width="2" height="2"/><rect x="17" y="32" width="2" height="2"/></g>',
);
const CODE = svg(
  '<rect width="48" height="48" rx="7" fill="#1f4d43"/>' +
    '<path d="M17 15l-9 9 9 9M31 15l9 9-9 9" fill="none" stroke="#d7fff2" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M27 11l-6 26" stroke="#6fe0bd" stroke-width="3" stroke-linecap="round"/>',
);

// a graph's two axes and one curve
const PLOTS = svg(
  '<rect width="48" height="48" rx="7" fill="#262422"/>' +
    '<path d="M10 9v30h30" fill="none" stroke="#b8b4ae" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M13 33c7 0 7-19 14-19s6 12 13 12" fill="none" stroke="#ee6a4c" stroke-width="3" stroke-linecap="round"/>',
);

export const ROCKET_ICONS: Partial<Record<string, string>> = { iclayout: IC_LAYOUT, code: CODE, plots: PLOTS };

export const ROCKET_TILES = [
  { id: 'iclayout', name: 'IC Layout', desc: 'Edit the chip layout', tip: 'Edit the chip layout' },
  {
    id: 'code',
    name: 'Code Editor',
    desc: 'Write the digital and analog blocks as code',
    tip: 'Verilog and gdsfactory code, with a terminal',
  },
];

/** What a window asks for: a window brought up, beside another one if named, with what it is about. */
export interface OpenRequest {
  kind: RocketKind | 'schematic' | 'pcb';
  beside?: 'schematic' | 'pcb' | RocketKind;
  /** For the window that opens, e.g. the block whose source to show. */
  detail?: unknown;
}

const OPEN = 'rocket:open-window';
const last = new Map<OpenRequest['kind'], OpenRequest>();

export function openRocketWindow(request: OpenRequest): void {
  last.set(request.kind, request);
  window.dispatchEvent(new CustomEvent<OpenRequest>(OPEN, { detail: request }));
}

/** Requests for any window. One made before the listener mounted is read with `lastRequest`. */
export function onOpenRequest(listener: (request: OpenRequest) => void): () => void {
  const handle = (event: Event) => listener((event as CustomEvent<OpenRequest>).detail);
  window.addEventListener(OPEN, handle);
  return () => window.removeEventListener(OPEN, handle);
}

export const lastRequest = (kind: OpenRequest['kind']): OpenRequest | undefined => last.get(kind);

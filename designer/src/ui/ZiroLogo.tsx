// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ZiroEDA and contributors.
/**
 * The product's mark (docs/brand/logo.svg), drawn inline so it needs no network round trip in the app
 * shell. `designer/public/favicon.svg` is the same artwork as a file, for the browser tab; the two must
 * be changed together. The component keeps its upstream name until the internal names are renamed.
 *
 * `size` is the drawn square in CSS px. The default 16 is the menubar's: the bar is `--menu-row` tall
 * (26px, measured from GtkMenuBar) and a 16px mark sits inside its text line.
 */
import type { JSX } from 'react';

// The mark's own colours: they ARE the logo, so they take no theme token.
const TILE = '#ee6a4c'; // [art] docs/brand/logo.svg
const INK = '#ffffff'; // [art] docs/brand/logo.svg
const FLAME = '#ffd3c6'; // [art] docs/brand/logo.svg

export function ZiroLogo({ size = 16 }: { size?: number }): JSX.Element {
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      // Decorative: the text beside it already says the name.
      aria-hidden="true"
      focusable="false"
      style={{ display: 'block', flex: '0 0 auto' }}
    >
      <rect width="64" height="64" rx="15" fill={TILE} />
      <path d="M32 8.5c6.4 5.2 9.2 12.6 9.2 21.6V46H22.8V30.1c0-9 2.8-16.4 9.2-21.6z" fill={INK} />
      <circle cx="32" cy="27" r="4.3" fill={TILE} />
      <path d="M22.8 36.5 15.5 45v5.2l7.3-3.2zM41.2 36.5 48.5 45v5.2l-7.3-3.2z" fill={INK} />
      <path
        d="M17.8 23.5h5M17.8 30h5M41.2 23.5h5M41.2 30h5"
        stroke={INK}
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <path d="M27.6 49h8.8L32 57.5z" fill={FLAME} />
    </svg>
  );
}

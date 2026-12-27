// SPDX-License-Identifier: GPL-3.0-or-later
// Which plots lie over which text boxes, and where. No screen code, so it can be tested.

export const INSET = 6; // CSS px of the box left bare: that is where the editor's tools take hold of it

type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };

/** A box from the drawing's coordinates to the page's: `view` as last painted, `offset` of the canvas. */
export function over(start: Point, end: Point, view: { x: number; y: number; k: number }, ratio: number, offset: Point): Rect {
  const px = (v: number, origin: number) => (origin + v * view.k) * ratio;
  return {
    x: Math.round(px(Math.min(start.x, end.x), view.x) + offset.x) + INSET,
    y: Math.round(px(Math.min(start.y, end.y), view.y) + offset.y) + INSET,
    w: Math.round(Math.abs(end.x - start.x) * view.k * ratio) - 2 * INSET,
    h: Math.round(Math.abs(end.y - start.y) * view.k * ratio) - 2 * INSET,
  };
}

/** Exactly one entry for each box in `boxes`: made when new, kept while it is there, dropped when gone. */
export function reconcile<B, E>(boxes: Iterable<B>, laid: Map<B, E>, make: (box: B) => E, drop: (entry: E) => void): void {
  const seen = new Set(boxes);
  for (const [box, entry] of [...laid])
    if (!seen.has(box)) {
      drop(entry);
      laid.delete(box);
    }
  for (const box of seen) if (!laid.has(box)) laid.set(box, make(box));
}

// A tile's free width, dragged from its end edge. Stored in units so it follows the bar's size preset:
// 1, 2 and 3 units land exactly on 1x1, 2x1 and 3x1.

import type { SizeTokens, Span } from "../types/prisma";

const UNITS: Partial<Record<Span, number>> = { "1x1": 1, "2x1": 2, "3x1": 3 };
/** Pull toward icon / 1x1 / 2x1 / 3x1 when the edge comes this close. */
export const SNAP_PX = 8;

export const unitsToPx = (u: number, s: SizeTokens) => u * (s.unit + s.gap) - s.gap;
export const pxToUnits = (px: number, s: SizeTokens) => (px + s.gap) / (s.unit + s.gap);

/** The sizes a dragged width can show, narrowest first; "auto" hugs its content, so it has no width to drag to. */
function steps(sizes: Span[], s: SizeTokens): [Span, number][] {
  return sizes
    .filter((sp) => sp === "icon" || UNITS[sp] !== undefined)
    // The icon tile is square: as wide as the tile is tall (--lb-tile-h).
    .map((sp): [Span, number] => [sp, sp === "icon" ? s.height - 2 * s.padding - 2 : unitsToPx(UNITS[sp]!, s)])
    .sort((a, b) => a[1] - b[1]);
}

/** Narrowest and widest px the edge can reach; null when the widget has nothing to drag between. */
export function widthRange(sizes: Span[], s: SizeTokens): [number, number] | null {
  const st = steps(sizes, s);
  if (st.length < 2) return null;
  return [st[0][1], st[st.length - 1][1]];
}

/** The size whose layout shows at `px`: the nearest one, so the swap happens halfway between two. */
export function spanAt(px: number, sizes: Span[], s: SizeTokens): Span {
  let best = steps(sizes, s)[0];
  for (const st of steps(sizes, s)) if (Math.abs(st[1] - px) < Math.abs(best[1] - px)) best = st;
  return best[0];
}

/** `px` pulled onto a size it is within SNAP_PX of, and that size's name. */
export function snap(px: number, sizes: Span[], s: SizeTokens): { px: number; at: Span | null } {
  const hit = steps(sizes, s).find(([, w]) => Math.abs(w - px) <= SNAP_PX);
  return hit ? { px: hit[1], at: hit[0] } : { px, at: null };
}

import type { DisplayEntry } from "./state-tracker.js";

/** Session rows that fit on one touch-strip zone (200x100 px). */
export const MONITOR_ROWS = 3;

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/**
 * Index of the selected session. An unknown or missing selection (the session
 * ended, or nothing selected yet) falls back to the first row.
 */
export function selectedIndex(entries: readonly DisplayEntry[], selectedId: string | undefined): number {
  if (selectedId === undefined) return 0;
  const i = entries.findIndex((e) => e.session.sessionId === selectedId);
  return i < 0 ? 0 : i;
}

/**
 * Dial rotation moves the selection by `ticks`, clamped at both ends (no wrap, so
 * a fast spin stops at the last session rather than jumping to the top).
 * Returns the new selected sessionId, or undefined when there are no sessions.
 */
export function moveSelection(
  entries: readonly DisplayEntry[],
  selectedId: string | undefined,
  ticks: number,
): string | undefined {
  if (entries.length === 0) return undefined;
  const next = clamp(selectedIndex(entries, selectedId) + ticks, 0, entries.length - 1);
  return entries[next].session.sessionId;
}

/**
 * Half-open [start, end) range of rows to draw, keeping the selection roughly
 * centred and never scrolling past either end of the list.
 */
export function visibleWindow(
  entries: readonly DisplayEntry[],
  selectedId: string | undefined,
  rows = MONITOR_ROWS,
): { start: number; end: number } {
  const n = entries.length;
  if (n <= rows) return { start: 0, end: n };
  const sel = selectedIndex(entries, selectedId);
  const start = clamp(sel - Math.floor(rows / 2), 0, n - rows);
  return { start, end: start + rows };
}

/** Shorten a label to `max` characters, marking the cut with an ellipsis. */
export function truncate(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max - 1).join("") + "…";
}

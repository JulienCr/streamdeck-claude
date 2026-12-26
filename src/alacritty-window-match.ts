/** Minimal shape the matcher needs; the backend passes richer objects (HWND). */
export interface TitledWindow {
  title: string;
}

/**
 * Pick the Alacritty window hosting a session, or null.
 *
 * Alacritty shows whatever title the shell or program sets (OSC 0). Claude Code
 * sets that title to the session name, so an exact (case-insensitive) match on
 * the session label wins; failing that, a title containing the label. Untitled
 * windows never qualify. Ties go to the first window.
 */
export function pickAlacrittyWindow<W extends TitledWindow>(
  label: string,
  windows: readonly W[],
): W | null {
  const want = label.trim().toLowerCase();
  if (!want) return null;
  const titled = windows.filter((w) => w.title.trim() !== "");
  const exact = titled.find((w) => w.title.trim().toLowerCase() === want);
  if (exact) return exact;
  return titled.find((w) => w.title.toLowerCase().includes(want)) ?? null;
}

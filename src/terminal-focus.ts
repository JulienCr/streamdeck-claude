import streamDeck from "@elgato/streamdeck";
import type { SessionOrigin } from "./sessions.js";
import type { TerminalKind } from "./terminal-kind.js";
import { focusWarpTabForCwd } from "./warp-focus.js";
import { focusVscodeWindowForCwd } from "./vscode-focus.js";
import { focusAlacrittyWindowForSession } from "./alacritty-focus.js";

/** Outcome of attempting to focus the terminal hosting a session. */
export interface FocusResult {
  matched: boolean;
  reason: string;
}

/**
 * Dispatch the slot-press focus by the terminal kind stamped at SessionStart.
 * Best-effort: the caller copies the cwd to the clipboard regardless.
 * `unknown` (unstamped or undetected sessions) must keep trying Warp, then VS Code.
 */
export async function focusTerminalForSession(opts: {
  cwd: string;
  /** Session label (name or cwd basename); alacritty matches it against window titles. */
  label: string;
  pid: number;
  terminal: TerminalKind;
  origin: SessionOrigin;
}): Promise<FocusResult> {
  const { cwd, label, pid, terminal, origin } = opts;
  switch (terminal) {
    case "warp":
      return focusWarpTabForCwd(cwd);
    case "vscode":
      return focusVscodeWindowForCwd(cwd, origin);
    case "alacritty":
      return focusAlacrittyWindowForSession({ label, pid, origin });
    case "iterm":
      return { matched: false, reason: "iterm-not-implemented" };
    case "other": {
      // A session stamped before the alacritty hook existed reads "other". The
      // ancestry check is exact, so it's safe to ask Alacritty for Windows sessions.
      const al = origin === "windows" ? await focusAlacrittyWindowForSession({ label, pid, origin }) : null;
      if (al?.matched) return al;
      return { matched: false, reason: `bare-terminal${al ? ` (${al.reason})` : ""}` };
    }
    case "unknown": {
      const warp = await focusWarpTabForCwd(cwd);
      if (warp.matched) return warp;
      // Unstamped sessions (event log wiped since SessionStart) land here. Windows
      // sessions get the exact alacritty ancestry check before the title-based VS Code match.
      if (origin === "windows") {
        const al = await focusAlacrittyWindowForSession({ label, pid, origin });
        if (al.matched) return al;
      }
      streamDeck.logger.info(`focus: unknown terminal, warp miss (${warp.reason}); trying vscode`);
      return focusVscodeWindowForCwd(cwd, origin);
    }
  }
}

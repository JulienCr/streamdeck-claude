import { STATES, type SessionState } from "./icons/states.js";
import { xmlEscape } from "./icons/text.js";
import { MONITOR_ROWS, selectedIndex, truncate, visibleWindow } from "./monitor-model.js";
import type { DisplayEntry } from "./state-tracker.js";

export const STRIP_W = 200;
export const STRIP_H = 100;

const ROW_H = STRIP_H / MONITOR_ROWS;
const FONT = "-apple-system,Segoe UI,Roboto,sans-serif";
const MONO = "ui-monospace,SFMono-Regular,Menlo,monospace";
const LABEL_MAX = 22;

/** Short status word shown under each session name. */
export const STATE_WORD: Record<SessionState, string> = {
  working: "working",
  subagent: "subagent",
  idle: "idle",
  awaiting: "awaiting you",
  awaiting_permission: "permission",
  awaiting_question: "question",
  awaiting_plan: "plan review",
  error: "error",
  throttled: "throttled",
  compacting: "compacting",
  finished: "finished",
  bg_working: "bg working",
  bg_awaiting_permission: "bg permission",
  bg_awaiting: "bg awaiting",
  bg_idle: "bg idle",
  empty: "",
};

/**
 * One 200x100 SVG for a touch-strip zone: up to three sessions, each with its
 * state colour, name and status word. The selected row is filled; small chevrons
 * on the right edge show when the list continues above or below the window.
 */
export function renderMonitorSvg(opts: {
  entries: readonly DisplayEntry[];
  selectedId?: string;
}): string {
  const { entries, selectedId } = opts;
  const body: string[] = [];

  if (entries.length === 0) {
    body.push(
      `<text x="${STRIP_W / 2}" y="${STRIP_H / 2 + 5}" font-family="${FONT}" font-size="14" font-weight="600" fill="#4b5563" text-anchor="middle">No active sessions</text>`,
    );
  } else {
    const { start, end } = visibleWindow(entries, selectedId);
    const sel = selectedIndex(entries, selectedId);
    for (let i = start; i < end; i++) {
      const { session, state } = entries[i];
      const def = STATES[state];
      const accent = def.palette.accent;
      const y0 = (i - start) * ROW_H;
      const isSel = i === sel;
      if (isSel) {
        body.push(
          `<rect x="2" y="${y0 + 2}" width="${STRIP_W - 4}" height="${ROW_H - 4}" rx="8" fill="${accent}" fill-opacity="0.22" stroke="${accent}" stroke-width="2"/>`,
        );
      }
      body.push(`<circle cx="16" cy="${y0 + ROW_H / 2}" r="5" fill="${accent}"/>`);
      body.push(
        `<text x="28" y="${y0 + 14}" font-family="${FONT}" font-size="14" font-weight="700" fill="${def.palette.label}">${xmlEscape(truncate(session.label, LABEL_MAX))}</text>`,
      );
      body.push(
        `<text x="28" y="${y0 + 27}" font-family="${MONO}" font-size="10" font-weight="700" fill="${accent}" opacity="0.9">${xmlEscape(STATE_WORD[state])}</text>`,
      );
    }
    if (start > 0) {
      body.push(`<text x="${STRIP_W - 8}" y="11" font-family="${MONO}" font-size="9" fill="#6b7280" text-anchor="end">▲</text>`);
    }
    if (end < entries.length) {
      body.push(`<text x="${STRIP_W - 8}" y="${STRIP_H - 4}" font-family="${MONO}" font-size="9" fill="#6b7280" text-anchor="end">▼</text>`);
    }
  }

  // No background rect: the SVG stays transparent so the strip's own backdrop shows through.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${STRIP_W}" height="${STRIP_H}" viewBox="0 0 ${STRIP_W} ${STRIP_H}">`
    + body.join("")
    + `</svg>`;
}

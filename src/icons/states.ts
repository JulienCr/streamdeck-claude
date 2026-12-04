import {
  awaitingPulse,
  clawdIdleLook,
  compactingSqueeze,
  emptyDashed,
  errorBolt,
  finishedCheck,
  permissionPulse,
  planPulse,
  questionPulse,
  spinnerArc,
  subagentBranch,
  throttledClock,
} from "./motifs.js";

type Palette = { bg: string; accent: string; label: string };
type MotifFn = (frame: number, color: string) => string;

interface StateDef {
  palette: Palette;
  /** True if the motif itself uses `frame` (independent of marquee on labels). */
  animated: boolean;
  /** When true, render.ts overlays the accent color on top of `bg` at a frame-driven
   *  opacity, so the whole tile pulses to "full colour" while the user is being
   *  asked to do something — much easier to spot from a distance than the motif
   *  alone. */
  pulseBg: boolean;
  motif: MotifFn;
}

export const STATES = {
  working:       { palette: { bg: "#0f1115", accent: "#fbbf24", label: "#fde68a" }, animated: true,  pulseBg: false, motif: spinnerArc },
  subagent:      { palette: { bg: "#0f1115", accent: "#fbbf24", label: "#fde68a" }, animated: true,  pulseBg: false, motif: subagentBranch },
  idle:          { palette: { bg: "#0f1115", accent: "#3b82f6", label: "#bfdbfe" }, animated: true,  pulseBg: false, motif: clawdIdleLook },
  awaiting:            { palette: { bg: "#1a1208", accent: "#f97316", label: "#fed7aa" }, animated: true,  pulseBg: true,  motif: awaitingPulse },
  awaiting_permission: { palette: { bg: "#1a1308", accent: "#f59e0b", label: "#fde68a" }, animated: true,  pulseBg: true,  motif: permissionPulse },
  awaiting_question:   { palette: { bg: "#08191c", accent: "#06b6d4", label: "#a5f3fc" }, animated: true,  pulseBg: true,  motif: questionPulse },
  awaiting_plan:       { palette: { bg: "#15102a", accent: "#a78bfa", label: "#ddd6fe" }, animated: true,  pulseBg: true,  motif: planPulse },
  error:         { palette: { bg: "#1a0a0a", accent: "#ef4444", label: "#fecaca" }, animated: true,  pulseBg: true,  motif: errorBolt },
  // Amber-brown, deliberately duller/darker than awaiting's orange/amber and
  // far from error's red — an automatic backoff, not something to act on, so
  // the calm clock motif skips the pulseBg "needs you" flash entirely.
  throttled:     { palette: { bg: "#180f02", accent: "#b45309", label: "#fcd34d" }, animated: true,  pulseBg: false, motif: throttledClock },
  // Teal, distinct from working's amber — an informational "in progress"
  // state, not urgent, so no pulseBg.
  compacting:    { palette: { bg: "#04120f", accent: "#2dd4bf", label: "#99f6e4" }, animated: true,  pulseBg: false, motif: compactingSqueeze },
  finished:      { palette: { bg: "#0a1410", accent: "#22c55e", label: "#bbf7d0" }, animated: false, pulseBg: false, motif: finishedCheck },
  bg_working:             { palette: { bg: "#10131a", accent: "#8b9cff", label: "#c7d2fe" }, animated: true,  pulseBg: false, motif: spinnerArc },
  // bg_awaiting* partagent la même palette à dessein : états bg basse priorité, le motif seul les distingue.
  bg_awaiting_permission: { palette: { bg: "#12132e", accent: "#a5b4fc", label: "#ddd6fe" }, animated: true,  pulseBg: true,  motif: permissionPulse },
  bg_awaiting:            { palette: { bg: "#12132e", accent: "#a5b4fc", label: "#ddd6fe" }, animated: true,  pulseBg: true,  motif: awaitingPulse },
  bg_idle:                { palette: { bg: "#10131a", accent: "#6b7fd0", label: "#c7d2fe" }, animated: true,  pulseBg: false, motif: clawdIdleLook },
  empty:         { palette: { bg: "#0a0b0e", accent: "#374151", label: "#4b5563" }, animated: false, pulseBg: false, motif: emptyDashed },
} satisfies Record<string, StateDef>;

export type SessionState = keyof typeof STATES;

/** True for the dedicated background-agent states. The `bg_` prefix is the
 *  single source of truth — render.ts uses this to draw the "bg" badge. */
export const isBgState = (s: SessionState): boolean => s.startsWith("bg_");

export type StateGroup = "attention" | "working" | "idle";

/** Overview-window metadata per state: French label + grouping. Kept beside
 *  STATES so a new state is registered in one place. */
export const STATE_OVERVIEW: Record<SessionState, { label: string; group: StateGroup }> = {
  working:             { label: "En cours", group: "working" },
  subagent:            { label: "Sous-agent", group: "working" },
  idle:                { label: "Inactive", group: "idle" },
  awaiting:            { label: "En attente", group: "attention" },
  awaiting_permission: { label: "Permission ?", group: "attention" },
  awaiting_question:   { label: "Question", group: "attention" },
  awaiting_plan:       { label: "Plan à valider", group: "attention" },
  error:               { label: "Erreur", group: "attention" },
  throttled:           { label: "Limite de débit", group: "working" },
  compacting:          { label: "Compactage", group: "working" },
  finished:            { label: "Terminée", group: "idle" },
  bg_working:             { label: "En cours · arrière-plan", group: "working" },
  bg_awaiting_permission: { label: "Permission ? · arrière-plan", group: "attention" },
  bg_awaiting:            { label: "En attente · arrière-plan", group: "attention" },
  bg_idle:                { label: "Inactive · arrière-plan", group: "idle" },
  empty:                  { label: "Vide", group: "idle" },
};

import { readdir, readFile, stat, unlink } from "node:fs/promises";
import { platform } from "node:os";
import { join } from "node:path";
import streamDeck from "@elgato/streamdeck";
import type { SessionState } from "./icons/index.js";
import type { TerminalKind } from "./terminal-kind.js";
import { WIN_SESSIONS_DIR, WSL_ENABLED, WSL_SESSIONS_DIR, WSL_SESSIONS_DIR_FROM_WIN } from "./env.js";
import { parseEventLog, reduceEvents, type DerivedState, type TodoStatus } from "./session-events.js";

/** WSL or Windows-native Claude Code session — they live in different folders
 *  with different process namespaces and need different liveness checks. */
export type SessionOrigin = "wsl" | "windows";

export interface SessionSourceDir {
  origin: SessionOrigin;
  path: string;
}

/** Where Claude Code writes per-pid session state. From a Windows-side plugin
 *  we read both the WSL home (over the `\\wsl.localhost\<distro>` UNC) and the
 *  Windows home. From a Linux-side plugin only WSL sessions are visible. */
export const SESSION_SOURCES: SessionSourceDir[] = platform() === "win32"
  ? [
      ...(WSL_ENABLED ? [{ origin: "wsl" as const, path: WSL_SESSIONS_DIR_FROM_WIN }] : []),
      { origin: "windows", path: WIN_SESSIONS_DIR },
    ]
  : [
      { origin: "wsl", path: WSL_SESSIONS_DIR },
    ];

/** Surface readdir errors to the polling loop so it can log them once. */
export let lastReadError: string | undefined;

/** Cache of derived state per event-log path. Re-reading + reducing the NDJSON
 *  every tick is wasteful since the log only grows when a hook fires; gate it
 *  on (mtimeMs, size) so unchanged logs short-circuit. Keyed by full path so
 *  wsl/windows source dirs with the same sessionId don't collide. */
interface EventLogCacheEntry {
  mtimeMs: number;
  size: number;
  derived: DerivedState;
}
const eventLogCache = new Map<string, EventLogCacheEntry>();

/** Cache of parsed <pid>.json keyed by full path, gated on (mtimeMs, size) so a
 *  session file unchanged since last tick skips the readFile + JSON.parse — each
 *  read is a round-trip over the slow `\\wsl.localhost\` UNC, and an idle session
 *  doesn't rewrite its json. Only validated sessions are cached. */
interface JsonCacheEntry {
  mtimeMs: number;
  size: number;
  raw: RawSession;
}
const jsonCache = new Map<string, JsonCacheEntry>();

interface RawSession {
  pid: number;
  sessionId: string;
  cwd: string;
  startedAt: number;
  status?: string;
  updatedAt?: number;
  name?: string;
  /** "interactive" | "bg" (Claude Code 2.1.x). Absent sur les anciennes versions. */
  kind?: string;
  /** Pour les bg en attente : ex. "permission prompt". */
  waitingFor?: string;
}

export interface SessionInfo {
  pid: number;
  sessionId: string;
  cwd: string;
  /** Project label = name field if set, else basename(cwd). */
  label: string;
  startedAt: number;
  rawStatus: "busy" | "idle";
  /** Awaiting a generic input notification from the user (elicitation_dialog,
   *  or any in-turn Notification with no/unknown notifType). */
  awaiting: boolean;
  /** Awaiting tool-permission approval (Notification[permission_prompt]). */
  awaitingPermission: boolean;
  /** Awaiting answer to an AskUserQuestion UI prompt (PreToolUse fired but no
   *  matching PostToolUse yet). */
  awaitingQuestion: boolean;
  /** Awaiting plan approval (ExitPlanMode tool used). */
  awaitingPlan: boolean;
  /** Last turn ended with StopFailure and no UserPromptSubmit since. */
  errored: boolean;
  /** Last turn ended with StopFailure[rate_limit|overloaded] — auto-retrying. */
  throttled: boolean;
  /** Between PreCompact and PostCompact. */
  compacting: boolean;
  /** At least one subagent currently running. */
  subagentActive: boolean;
  /** Count of background tasks (background_tasks with status "running") from
   *  the last Stop/SubagentStop that reported it. Outlives turn boundaries. */
  bgRunning: number;
  /** Last permission mode seen on a main-thread event: default/plan/acceptEdits/
   *  auto/dontAsk/bypassPermissions. Undefined until a hook reports one. */
  permissionMode?: string;
  /** Snapshot of the last TodoWrite call's statuses; empty if none seen. */
  todos: TodoStatus[];
  origin: SessionOrigin;
  /** Terminal host (from the event-log SessionStart stamp); drives slot-press focus. */
  terminal: TerminalKind;
  /** Transcript file path stamped at SessionStart (undefined for older sessions). */
  transcriptPath?: string;
  /** ts of the last UserPromptSubmit. */
  lastPromptAt?: number;
  /** Main-thread tool currently running, if any. */
  currentTool?: string;
  /** ts of the last event in the session's NDJSON log. */
  lastEventAt?: number;
  /** "interactive" par défaut si le json n'a pas de champ `kind`. */
  kind: "interactive" | "bg";
  /** Statut brut NON coercé du json pour les bg (ex. "waiting", "running"). undefined pour interactive ; à ne pas confondre avec rawStatus (coercé "busy"|"idle", inutilisé pour les bg). */
  bgStatus?: string;
  /** `waitingFor` du json pour les bg (ex. "permission prompt"). */
  bgWaitingFor?: string;
  /** mtime logique du json (ms) si le json l'expose. Utilisé pour la liveness des bg (fraîcheur). */
  updatedAt?: number;
}

const isPositiveInt = (x: unknown): x is number =>
  typeof x === "number" && Number.isInteger(x) && x > 0;

function basename(p: string): string {
  if (!p) return "";
  // Handle both `/` and `\` since Windows sessions report `D:\dev\foo`.
  const m = p.replace(/[\\/]+$/, "").match(/[^\\/]+$/);
  return m ? m[0] : p;
}

async function readOneSource(src: SessionSourceDir): Promise<SessionInfo[]> {
  let entries: string[];
  try {
    entries = await readdir(src.path);
  } catch (err) {
    lastReadError = `${src.origin}: ${err instanceof Error ? err.message : String(err)}`;
    return [];
  }
  const out: SessionInfo[] = [];
  await Promise.all(
    entries
      .filter((f) => /^\d+\.json$/.test(f))
      .map(async (f) => {
        const path = join(src.path, f);
        let raw: RawSession;
        try {
          const st = await stat(path);
          const cached = jsonCache.get(path);
          if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
            raw = cached.raw;
          } else {
            const parsed = JSON.parse(await readFile(path, "utf8")) as RawSession;
            if (!isPositiveInt(parsed.pid) || typeof parsed.sessionId !== "string" || typeof parsed.cwd !== "string") {
              return;
            }
            jsonCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, raw: parsed });
            raw = parsed;
          }
        } catch {
          return;
        }
        const status = raw.status === "busy" ? "busy" : "idle";
        const kind: "interactive" | "bg" = raw.kind === "bg" ? "bg" : "interactive";

        let derived: DerivedState = {
          awaiting: false, awaitingPermission: false, awaitingQuestion: false, awaitingPlan: false, errored: false, throttled: false, compacting: false, subagentActive: false, bgRunning: 0, todos: [], terminal: "unknown",
        };
        // Un agent bg tourne en headless et ne nourrit pas le pipeline de hooks :
        // son json (status/waitingFor) est la source de vérité. On saute donc
        // entièrement la lecture/réduction de l'event-log pour les bg.
        if (kind !== "bg") {
          const eventsPath = join(src.path, `${raw.sessionId}.events.ndjson`);
          try {
            const st = await stat(eventsPath);
            const cached = eventLogCache.get(eventsPath);
            if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
              derived = cached.derived;
            } else {
              const text = await readFile(eventsPath, "utf8");
              derived = reduceEvents(parseEventLog(text));
              eventLogCache.set(eventsPath, { mtimeMs: st.mtimeMs, size: st.size, derived });
            }
          } catch (err: unknown) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code !== "ENOENT") {
              streamDeck.logger.warn(
                `event-log read failed ${src.origin}/${raw.sessionId}: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
            // no event log yet (ENOENT) — defaults are fine; don't cache
          }
        }

        out.push({
          pid: raw.pid,
          sessionId: raw.sessionId,
          cwd: raw.cwd,
          label: raw.name?.trim() || basename(raw.cwd),
          startedAt: typeof raw.startedAt === "number" ? raw.startedAt : 0,
          rawStatus: status,
          kind,
          bgStatus: kind === "bg" ? raw.status : undefined,
          bgWaitingFor: kind === "bg" ? raw.waitingFor : undefined,
          updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : undefined,
          awaiting: derived.awaiting,
          awaitingPermission: derived.awaitingPermission,
          awaitingQuestion: derived.awaitingQuestion,
          awaitingPlan: derived.awaitingPlan,
          errored: derived.errored,
          throttled: derived.throttled,
          compacting: derived.compacting,
          subagentActive: derived.subagentActive,
          bgRunning: derived.bgRunning,
          permissionMode: derived.permissionMode,
          todos: derived.todos,
          origin: src.origin,
          terminal: derived.terminal,
          transcriptPath: derived.transcriptPath,
          lastPromptAt: derived.lastPromptAt,
          currentTool: derived.currentTool,
          lastEventAt: derived.lastEventAt,
        });
      }),
  );
  return out;
}

/** Reads every <pid>.json across all configured source directories. Stale
 *  (dead-pid) files are still returned; liveness filtering happens upstream. */
export async function readAllSessions(): Promise<SessionInfo[]> {
  lastReadError = undefined;
  const results = await Promise.all(SESSION_SOURCES.map(readOneSource));
  const sessions = results.flat();
  // Prune cache entries whose session is gone (SessionEnd unlinked the log, or
  // the .json disappeared) so the maps stay bounded by live-session count.
  const expectedLogs = new Set<string>();
  const expectedJson = new Set<string>();
  for (const s of sessions) {
    const src = SESSION_SOURCES.find((d) => d.origin === s.origin);
    if (!src) continue;
    expectedLogs.add(join(src.path, `${s.sessionId}.events.ndjson`));
    expectedJson.add(join(src.path, `${s.pid}.json`));
  }
  for (const key of eventLogCache.keys()) {
    if (!expectedLogs.has(key)) eventLogCache.delete(key);
  }
  for (const key of jsonCache.keys()) {
    if (!expectedJson.has(key)) jsonCache.delete(key);
  }
  return sessions;
}

/** Grace before a confirmed-dead session's <pid>.json is deleted. A dead file
 *  never changes yet pre-prune was re-read every tick over the slow UNC; we wait
 *  this long past the last write so we never race a session that just dropped its
 *  json but whose first liveness probe flaked (or one shown briefly as finished). */
const PRUNE_GRACE_MS = 60_000;

/** Deletes `<pid>.json` (and `<sid>.events.ndjson` unless a live file shares the
 *  sessionId) for interactive sessions that are not live and whose file is older than PRUNE_GRACE_MS.
 *  bg sessions are skipped (shared daemon PID). Origins in `skipOrigins` are
 *  skipped too: their liveness check failed, so "not live" proves nothing.
 *  Best-effort: unlink errors are swallowed and retried next tick.
 *  @param sources origin → session directory map; defaults to SESSION_SOURCES.
 *  @returns the number of session files removed. */
export async function pruneDeadSessions(
  sessions: SessionInfo[],
  live: ReadonlySet<SessionInfo>,
  now: number,
  skipOrigins: ReadonlySet<SessionOrigin> = new Set(),
  sources: readonly SessionSourceDir[] = SESSION_SOURCES,
): Promise<number> {
  let pruned = 0;
  const liveSids = new Set([...live].map((s) => s.sessionId));
  await Promise.all(
    sessions
      .filter((s) => s.kind !== "bg" && !skipOrigins.has(s.origin) && !live.has(s))
      .map(async (s) => {
        const src = sources.find((d) => d.origin === s.origin);
        if (!src) return;
        const jsonPath = join(src.path, `${s.pid}.json`);
        try {
          const st = await stat(jsonPath);
          if (now - st.mtimeMs < PRUNE_GRACE_MS) return; // too fresh to be sure it's dead junk
        } catch {
          return; // already gone or unreadable
        }
        try {
          await unlink(jsonPath);
          pruned++;
        } catch {
          return; // lost a race / no permission — leave the orphan log, retry next tick
        }
        jsonCache.delete(jsonPath);
        // The event log is shared with any live file carrying the same sessionId.
        if (liveSids.has(s.sessionId)) return;
        const eventsPath = join(src.path, `${s.sessionId}.events.ndjson`);
        try {
          await unlink(eventsPath);
        } catch {
          /* ENOENT or already gone — fine */
        }
        eventLogCache.delete(eventsPath);
      }),
  );
  return pruned;
}

/** Unlinks one `<sid>.events.ndjson` from the source dir matching `origin`.
 *  Idempotent (ENOENT counts as success) so a long-press reset on a slot whose
 *  agent hasn't emitted anything yet still feels like it "worked". */
export async function wipeSessionEventLog(
  sessionId: string,
  origin: SessionOrigin,
): Promise<{ wiped: boolean; error?: string }> {
  const src = SESSION_SOURCES.find((s) => s.origin === origin);
  if (!src) return { wiped: false, error: `no source for origin=${origin}` };
  try {
    await unlink(join(src.path, `${sessionId}.events.ndjson`));
    return { wiped: true };
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { wiped: true };
    return { wiped: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Unlinks every `<sid>.events.ndjson` across all configured source dirs.
 *  Safe to call any time: hooks just recreate the files on the next event.
 *  Used by the Setup action to force every slot back to a clean idle state. */
export async function wipeAllEventLogs(): Promise<{ wiped: number; errors: string[] }> {
  let wiped = 0;
  const errors: string[] = [];
  await Promise.all(
    SESSION_SOURCES.map(async (src) => {
      let entries: string[];
      try {
        entries = await readdir(src.path);
      } catch (err) {
        errors.push(`${src.origin}: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      const targets = entries.filter((f) => f.endsWith(".events.ndjson"));
      await Promise.all(
        targets.map(async (f) => {
          try {
            await unlink(join(src.path, f));
            wiped++;
          } catch (err) {
            errors.push(`${src.origin}/${f}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }),
      );
    }),
  );
  return { wiped, errors };
}

/** State for the icon, derived from session status + event-log projection + liveness.
 *  Priority: finished > error > throttled > awaiting_plan > awaiting_permission >
 *  awaiting_question > awaiting > compacting > subagent > working > idle.
 *  awaiting* beats rawStatus="busy": CC keeps the session busy while it waits. */
export function deriveState(s: SessionInfo, alive: boolean): SessionState {
  if (!alive) return "finished";
  if (s.kind === "bg") return deriveBgState(s);
  if (s.errored) return "error";
  if (s.throttled) return "throttled";
  if (s.awaitingPlan) return "awaiting_plan";
  if (s.awaitingPermission) return "awaiting_permission";
  if (s.awaitingQuestion) return "awaiting_question";
  if (s.awaiting) return "awaiting";
  if (s.compacting) return "compacting";
  if (s.rawStatus === "busy" && s.subagentActive) return "subagent";
  if (s.rawStatus === "busy") return "working";
  return "idle";
}

/** Mappe le json d'un agent bg vers un état bg_*. Table best-effort (un seul
 *  échantillon connu : status="waiting"/waitingFor="permission prompt") ; tout
 *  statut non-terminal inconnu retombe sur bg_idle. Les statuts terminaux sont
 *  déjà filtrés en amont par la liveness (→ finished/retiré), donc absents ici. */
function deriveBgState(s: SessionInfo): SessionState {
  const waitingFor = (s.bgWaitingFor ?? "").toLowerCase();
  if (waitingFor.includes("permission")) return "bg_awaiting_permission";
  const status = (s.bgStatus ?? "").toLowerCase();
  if (status === "waiting") return "bg_awaiting";
  if (status === "busy" || status === "running") return "bg_working";
  return "bg_idle";
}

import { access } from "node:fs/promises";
import { platform } from "node:os";
import type { SessionInfo, SessionOrigin } from "./sessions.js";
import { WSL_ENABLED, WSL_PROC_DIR_FROM_WIN } from "./env.js";

export type ProbeResult = "alive" | "dead" | "error";
export type Probe = (pid: number) => Promise<ProbeResult>;

export interface LivenessResult {
  /** Session entries (by object identity) whose process is currently alive. Per file: two files can share a sessionId. */
  live: Set<SessionInfo>;
  /** Whether any portion of the answer came from a cached fallback. */
  fromCache: boolean;
  /** Diagnostic when something went wrong. */
  error?: string;
  /** Origins whose check failed: their "not live" answer is unreliable and must not drive deletions. */
  failedOrigins: Set<SessionOrigin>;
}

export interface LivenessOptions {
  /** Probe for sessions of the `wsl` origin. */
  wslProbe: Probe;
  /** Probe for sessions of the `windows` origin. */
  windowsProbe: Probe;
  /** Must resolve true when the WSL side is reachable; a false answer fails the whole WSL check. */
  wslCanary?: () => Promise<boolean>;
  /** When false, windows-origin sessions cannot be checked and are assumed alive. */
  canCheckWindows: boolean;
  now?: () => number;
}

const CACHE_FALLBACK_MS = 10_000;

/** A bg agent counts as alive while its json was refreshed recently (generous on purpose). */
const FRESH_MS = 90_000;
const TERMINAL_BG_STATUS = new Set(["completed", "failed", "cancelled", "done"]);

/** bg liveness never touches the PID (shared --bg-spare daemon): freshness plus non-terminal status. */
function bgAlive(s: SessionInfo, now: number): boolean {
  if (s.updatedAt == null) return false;
  if (now - s.updatedAt >= FRESH_MS) return false;
  return !TERMINAL_BG_STATUS.has((s.bgStatus ?? "").toLowerCase());
}

/** In-process signal-0 probe: EPERM means the process exists, ESRCH that it doesn't. */
export const killProbe: Probe = async (pid) => {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EPERM") return "alive";
    if (code === "ESRCH") return "dead";
    return "error";
  }
};

/** Stat a `/proc/<pid>` entry; only ENOENT counts as dead, so call it after a passing canary. */
function procProbe(dir: string): Probe {
  return async (pid) => {
    try {
      await access(`${dir}\\${pid}`);
      return "alive";
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "ENOENT" ? "dead" : "error";
    }
  };
}

const wslProcCanary = async (): Promise<boolean> => (await procProbe(WSL_PROC_DIR_FROM_WIN)(1)) === "alive";

interface OriginAnswer {
  live: Set<number>;
  failed: boolean;
  fromCache: boolean;
  error?: string;
}

/**
 * Builds a liveness checker with its own per-origin cache of the last good
 * answer. A failed origin falls back to that answer for CACHE_FALLBACK_MS,
 * then to an empty set; either way it is reported in `failedOrigins`.
 */
export function createLivenessChecker(opts: LivenessOptions) {
  const now = opts.now ?? Date.now;
  const cache: Record<SessionOrigin, { lastLive: Set<number>; at: number }> = {
    wsl: { lastLive: new Set(), at: 0 },
    windows: { lastLive: new Set(), at: 0 },
  };

  function failure(origin: SessionOrigin, candidates: number[], why: string): OriginAnswer {
    const slot = cache[origin];
    const error = `${origin}: ${why}`;
    if (now() - slot.at < CACHE_FALLBACK_MS) {
      const cands = new Set(candidates);
      return { live: new Set([...slot.lastLive].filter((p) => cands.has(p))), failed: true, fromCache: true, error };
    }
    return { live: new Set(), failed: true, fromCache: false, error };
  }

  async function checkOrigin(origin: SessionOrigin, pids: number[], probe: Probe): Promise<OriginAnswer> {
    if (pids.length === 0) return { live: new Set(), failed: false, fromCache: false };
    if (origin === "wsl" && opts.wslCanary && !(await opts.wslCanary())) {
      return failure(origin, pids, "WSL unreachable");
    }
    const results = await Promise.all(pids.map(async (pid) => [pid, await probe(pid)] as const));
    if (results.some(([, r]) => r === "error")) return failure(origin, pids, "probe error");
    const live = new Set(results.filter(([, r]) => r === "alive").map(([pid]) => pid));
    cache[origin] = { lastLive: live, at: now() };
    return { live, failed: false, fromCache: false };
  }

  return async function filter(sessions: SessionInfo[]): Promise<LivenessResult> {
    const t = now();
    // bg sessions skip the PID check: only interactive ones feed the probes.
    const byOrigin: Record<SessionOrigin, number[]> = { wsl: [], windows: [] };
    for (const s of sessions) if (s.kind !== "bg") byOrigin[s.origin].push(s.pid);

    const winPids = byOrigin.windows;
    const [wslRes, winRes] = await Promise.all([
      checkOrigin("wsl", byOrigin.wsl, opts.wslProbe),
      opts.canCheckWindows
        ? checkOrigin("windows", winPids, opts.windowsProbe)
        : Promise.resolve<OriginAnswer>({
            live: new Set(winPids),
            failed: false,
            fromCache: false,
            error: winPids.length ? "windows-liveness skipped on linux host" : undefined,
          }),
    ]);

    const live = new Set<SessionInfo>();
    for (const s of sessions) {
      if (s.kind === "bg") {
        if (bgAlive(s, t)) live.add(s);
        continue;
      }
      if ((s.origin === "wsl" ? wslRes : winRes).live.has(s.pid)) live.add(s);
    }

    const failedOrigins = new Set<SessionOrigin>();
    if (wslRes.failed) failedOrigins.add("wsl");
    if (winRes.failed) failedOrigins.add("windows");
    const errors = [wslRes.error, winRes.error].filter(Boolean) as string[];
    return {
      live,
      fromCache: wslRes.fromCache || winRes.fromCache,
      error: errors.length ? errors.join("; ") : undefined,
      failedOrigins,
    };
  };
}

const onWindows = platform() === "win32";

/** Windows host: UNC /proc for WSL sessions. Elsewhere every checkable session is native to the host. */
export const filterLiveSessions = createLivenessChecker({
  wslProbe: onWindows ? procProbe(WSL_PROC_DIR_FROM_WIN) : killProbe,
  wslCanary: onWindows && WSL_ENABLED ? wslProcCanary : undefined,
  windowsProbe: killProbe,
  canCheckWindows: onWindows,
});

import { readdir, readFile } from "node:fs/promises";
import { platform } from "node:os";
import { WSL_PROC_DIR_FROM_WIN } from "./env.js";
import { spawnCapture } from "./spawn-capture.js";
import { runPowerShell } from "./win32-raise.js";
import type { SessionOrigin } from "./sessions.js";

export interface ProcRow {
  pid: number;
  ppid: number;
  bytes: number;
}

export interface ProcessDetails {
  memoryBytes: number | null;
  processCount: number | null;
}

const CACHE_MS = 5_000;
const cache = new Map<string, { at: number; value: ProcessDetails }>();

/** Sums `bytes` over `rootPid` and all its descendants; counts only rows found. */
export function sumDescendants(rows: readonly ProcRow[], rootPid: number): ProcessDetails {
  const children = new Map<number, ProcRow[]>();
  const byPid = new Map<number, ProcRow>();
  for (const r of rows) {
    byPid.set(r.pid, r);
    const list = children.get(r.ppid);
    if (list) list.push(r);
    else children.set(r.ppid, [r]);
  }
  const root = byPid.get(rootPid);
  if (!root) return { memoryBytes: null, processCount: null };
  const seen = new Set<number>([rootPid]);
  const stack = [root];
  let bytes = 0;
  while (stack.length > 0) {
    const cur = stack.pop()!;
    bytes += cur.bytes;
    for (const c of children.get(cur.pid) ?? []) {
      if (!seen.has(c.pid)) {
        seen.add(c.pid);
        stack.push(c);
      }
    }
  }
  return { memoryBytes: bytes, processCount: seen.size };
}

/** Parent pid from a `/proc/<n>/stat` line; comm may contain spaces and parens. */
export function parseStatPpid(stat: string): number | null {
  const rest = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/);
  const ppid = Number(rest[1]);
  return Number.isInteger(ppid) ? ppid : null;
}

/** VmRSS in bytes from a `/proc/<n>/status` body; 0 for kernel threads. */
export function parseVmRssBytes(status: string): number {
  const m = /^VmRSS:\s+(\d+)\s*kB/m.exec(status);
  return m ? Number(m[1]) * 1024 : 0;
}

async function readProcRows(procDir: string): Promise<ProcRow[]> {
  const names = (await readdir(procDir)).filter((n) => /^\d+$/.test(n));
  const rows = await Promise.all(
    names.map(async (n): Promise<ProcRow | null> => {
      try {
        const [stat, status] = await Promise.all([
          readFile(`${procDir}/${n}/stat`, "utf8"),
          readFile(`${procDir}/${n}/status`, "utf8"),
        ]);
        const ppid = parseStatPpid(stat);
        return ppid === null ? null : { pid: Number(n), ppid, bytes: parseVmRssBytes(status) };
      } catch {
        return null;
      }
    }),
  );
  return rows.filter((r): r is ProcRow => r !== null);
}

async function listWindowsRows(): Promise<ProcRow[]> {
  const script =
    "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId),$($_.ParentProcessId),$($_.WorkingSetSize)\" }\nWrite-Output 'OK'";
  const r = await runPowerShell(script, 8_000);
  if (!r.ok) throw new Error(r.error);
  return r.out.split(/\r?\n/).flatMap((l) => {
    const [pid, ppid, bytes] = l.trim().split(",").map(Number);
    return [pid, ppid, bytes].every(Number.isFinite) ? [{ pid, ppid, bytes }] : [];
  });
}

async function listPsRows(): Promise<ProcRow[]> {
  const r = await spawnCapture("ps", ["-A", "-o", "pid=,ppid=,rss="], { timeoutMs: 5_000 });
  if (r.code !== 0) throw new Error(r.err ?? r.stderr);
  return r.stdout.split("\n").flatMap((l) => {
    const [pid, ppid, kb] = l.trim().split(/\s+/).map(Number);
    return [pid, ppid, kb].every(Number.isFinite) ? [{ pid, ppid, bytes: kb * 1024 }] : [];
  });
}

function listRows(origin: SessionOrigin): Promise<ProcRow[]> {
  const host = platform();
  // Origin only distinguishes namespaces on Windows: native macOS sessions are tagged "wsl".
  if (host === "darwin") return listPsRows();
  if (host !== "win32") return readProcRows("/proc");
  return origin === "wsl" ? readProcRows(WSL_PROC_DIR_FROM_WIN) : listWindowsRows();
}

/** Drops cache entries for sessions not in `keep`. */
export function pruneProcessCache(keep: ReadonlySet<string>): void {
  for (const k of cache.keys()) if (!keep.has(k)) cache.delete(k);
}

/** Resident memory of a session's process tree, cached 5 s per session. Never throws. */
export async function getProcessDetails(sessionId: string, pid: number, origin: SessionOrigin): Promise<ProcessDetails> {
  const hit = cache.get(sessionId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  let value: ProcessDetails;
  try {
    value = sumDescendants(await listRows(origin), pid);
  } catch {
    value = { memoryBytes: null, processCount: null };
  }
  cache.set(sessionId, { at: Date.now(), value });
  return value;
}

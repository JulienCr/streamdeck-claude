import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export interface Recap {
  title?: string;
  recap?: string;
  /** ms epoch of the recap's `timestamp`. */
  recapAt?: number;
  /** Model id of the last main-thread assistant entry. */
  model?: string;
  /** Top-level `gitBranch` of that same entry. */
  branch?: string;
  /** input + cache_read + cache_creation tokens of that same entry. */
  contextTokens?: number;
}

const CHUNK_BYTES = 256 * 1024;
const BUDGET_BYTES = 8 * 1024 * 1024;
const RECAP_SUFFIX = " (turn off recaps in /config)";

const cache = new Map<string, { size: number; result: Recap }>();

interface ScanLimits {
  chunkBytes: number;
  budgetBytes: number;
}

/** Extracts the last recap and ai-title from a transcript by scanning it from
 *  the end. Cached per path on file size; never throws (missing file -> {}). */
export async function readRecap(path: string, limits: Partial<ScanLimits> = {}): Promise<Recap> {
  try {
    const { size } = await stat(path);
    const cached = cache.get(path);
    if (cached && cached.size === size) return cached.result;
    const lim = { chunkBytes: CHUNK_BYTES, budgetBytes: BUDGET_BYTES, ...limits };
    let result: Recap | undefined;
    if (cached && size > cached.size) {
      const from = await lineStartBefore(path, cached.size);
      if (from !== undefined) result = { ...cached.result, ...(await scanBackwards(path, from, size, lim)) };
    }
    result ??= await scanBackwards(path, 0, size, lim);
    cache.set(path, { size, result });
    return result;
  } catch {
    return {};
  }
}

/** Offset of the first byte of the line containing `offset - 1`; undefined when no newline is found nearby. */
async function lineStartBefore(path: string, offset: number): Promise<number | undefined> {
  const start = Math.max(0, offset - 64 * 1024);
  const fh = await open(path, "r");
  try {
    const bytes = new Uint8Array(offset - start);
    await fh.read(bytes, 0, bytes.length, start);
    const nl = Buffer.from(bytes).lastIndexOf(0x0a);
    if (nl !== -1) return start + nl + 1;
    return start === 0 ? 0 : undefined;
  } finally {
    await fh.close();
  }
}

/** Scans bytes [lo, hi) newest line first; `lo` must be a line start. */
async function scanBackwards(path: string, lo: number, hi: number, limits: ScanLimits): Promise<Recap> {
  const out: Recap = {};
  const fh = await open(path, "r");
  try {
    let pos = hi;
    let scanned = 0;
    let carry = new Uint8Array(0);
    while (pos > lo && scanned < limits.budgetBytes && !isComplete(out)) {
      const n = Math.min(limits.chunkBytes, pos - lo);
      pos -= n;
      scanned += n;
      const chunk = new Uint8Array(n);
      await fh.read(chunk, 0, n, pos);
      const buf = Buffer.concat([chunk, carry]) as Buffer;
      // Bytes before the first newline may be the tail of a line that started
      // in the previous (earlier) chunk: hold them back until it is read.
      const firstNl = pos > lo ? buf.indexOf(0x0a) : -1;
      if (pos > lo && firstNl === -1) {
        carry = new Uint8Array(buf);
        continue;
      }
      carry = pos > lo ? new Uint8Array(buf.subarray(0, firstNl)) : new Uint8Array(0);
      const lines = buf.subarray(pos > lo ? firstNl + 1 : 0).toString("utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) absorbLine(lines[i], out);
    }
  } finally {
    await fh.close();
  }
  return out;
}

function isComplete(r: Recap): boolean {
  return r.title !== undefined && r.recap !== undefined && r.model !== undefined && r.contextTokens !== undefined;
}

function absorbLine(line: string, out: Recap): void {
  const wantRecap = out.recap === undefined && line.includes('"away_summary"');
  const wantTitle = out.title === undefined && line.includes('"ai-title"');
  const wantUsage = out.model === undefined && line.includes('"type":"assistant"');
  if (!wantRecap && !wantTitle && !wantUsage) return;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line);
  } catch {
    return;
  }
  if (wantRecap && obj.type === "system" && obj.subtype === "away_summary" && typeof obj.content === "string") {
    out.recap = obj.content.endsWith(RECAP_SUFFIX) ? obj.content.slice(0, -RECAP_SUFFIX.length) : obj.content;
    const at = typeof obj.timestamp === "string" ? Date.parse(obj.timestamp) : NaN;
    if (!Number.isNaN(at)) out.recapAt = at;
  } else if (wantTitle && obj.type === "ai-title" && typeof obj.aiTitle === "string") {
    out.title = obj.aiTitle;
  } else if (wantUsage && obj.type === "assistant" && obj.isSidechain !== true) {
    absorbAssistant(obj, out);
  }
}

function absorbAssistant(obj: Record<string, unknown>, out: Recap): void {
  const msg = obj.message as { model?: unknown; usage?: Record<string, unknown> } | undefined;
  if (!msg || typeof msg.model !== "string") return;
  out.model = msg.model;
  if (typeof obj.gitBranch === "string" && obj.gitBranch) out.branch = obj.gitBranch;
  const u = msg.usage;
  if (u && typeof u.input_tokens === "number") {
    const n = (k: string) => (typeof u[k] === "number" ? (u[k] as number) : 0);
    out.contextTokens = u.input_tokens + n("cache_read_input_tokens") + n("cache_creation_input_tokens");
  }
}

/** Claude Code's project dir name for a cwd: every non-alphanumeric char becomes `-`. */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

const NEGATIVE_TTL_MS = 60_000;
const found = new Map<string, string>();
const missing = new Map<string, number>();

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Locates a session's transcript: the hook-stamped path, else the encoded-cwd
 *  guess, else a scan of every project dir. Returns undefined; never throws. */
export async function resolveTranscriptPath(
  session: { sessionId: string; cwd?: string; transcriptPath?: string },
  claudeHome: string,
  now: number = Date.now(),
): Promise<string | undefined> {
  if (session.transcriptPath) return session.transcriptPath;
  const id = session.sessionId;
  const hit = found.get(id);
  if (hit) return hit;
  const missAt = missing.get(id);
  if (missAt !== undefined && now - missAt < NEGATIVE_TTL_MS) return undefined;
  try {
    const projects = join(claudeHome, "projects");
    const file = `${id}.jsonl`;
    const guess = session.cwd ? join(projects, encodeProjectDir(session.cwd), file) : undefined;
    let path = guess && (await exists(guess)) ? guess : undefined;
    if (!path) {
      for (const dir of await readdir(projects)) {
        const candidate = join(projects, dir, file);
        if (await exists(candidate)) { path = candidate; break; }
      }
    }
    if (path) { found.set(id, path); missing.delete(id); return path; }
  } catch {
    // projects dir unreadable: treat as not found
  }
  missing.set(id, now);
  return undefined;
}

/** Drops cache entries for sessions/paths not in the given sets. */
export function pruneRecapCaches(keepPaths: ReadonlySet<string>, keepSessionIds: ReadonlySet<string>): void {
  for (const k of cache.keys()) if (!keepPaths.has(k)) cache.delete(k);
  for (const k of found.keys()) if (!keepSessionIds.has(k)) found.delete(k);
  for (const k of missing.keys()) if (!keepSessionIds.has(k)) missing.delete(k);
}

/** Test hook: forget resolved and negative cache entries. */
export function clearResolverCache(): void {
  found.clear();
  missing.clear();
}

/** Test hook: current cache sizes. */
export function cacheSizes(): { recaps: number; found: number; missing: number } {
  return { recaps: cache.size, found: found.size, missing: missing.size };
}

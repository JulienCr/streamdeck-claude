import { createServer, type Server } from "node:http";
import streamDeck from "@elgato/streamdeck";
import { STATES, STATE_OVERVIEW, type StateGroup } from "./icons/states.js";
import { claudeHomeFor, toReadablePath } from "./env.js";
import { pruneRecapCaches, readRecap, resolveTranscriptPath, type Recap } from "./transcript-recap.js";
import { getProcessDetails, pruneProcessCache } from "./process-tree.js";
import type { SessionOrigin } from "./sessions.js";
import { focusTerminalForSession } from "./terminal-focus.js";
import type { DisplayEntry } from "./state-tracker.js";

export const OVERVIEW_PORT = 53977;

export interface OverviewSession {
  sessionId: string;
  slot: number | null;
  state: string;
  stateLabel: string;
  accent: string;
  group: StateGroup;
  tool: string | null;
  title: string;
  recap: string | null;
  recapAt: number | null;
  stale: boolean;
  startedAt: number | null;
  lastActivityAt: number | null;
  model: string | null;
  branch: string | null;
  contextTokens: number | null;
  killable: boolean;
}

export interface OverviewDeps {
  getEntries: () => DisplayEntry[];
  getSlotCount: () => number;
  /** Kills the session's process and refreshes state. */
  killSession: (pid: number, sessionId: string, origin: SessionOrigin) => Promise<void>;
}

/** Pure builder for `GET /sessions`. `entries` must be in key order: the first
 *  `slotCount` entries (finished ones included) are the ones on keys. */
export function buildSessionsPayload(
  entries: readonly DisplayEntry[],
  slotCount: number,
  recaps: ReadonlyMap<string, Recap>,
): { sessions: OverviewSession[] } {
  const sessions: OverviewSession[] = [];
  entries.forEach((e, index) => {
    if (e.state === "finished") return;
    const { session } = e;
    const r = recaps.get(session.sessionId) ?? {};
    const meta = STATE_OVERVIEW[e.state];
    sessions.push({
      sessionId: session.sessionId,
      slot: index < slotCount ? index + 1 : null,
      state: e.state,
      stateLabel: meta.label,
      accent: STATES[e.state].palette.accent,
      group: meta.group,
      tool: session.currentTool ?? null,
      title: r.title ?? session.label,
      recap: r.recap ?? null,
      recapAt: r.recapAt ?? null,
      startedAt: session.startedAt || null,
      lastActivityAt: session.lastEventAt ?? (session.startedAt || null),
      model: r.model ?? null,
      branch: r.branch ?? null,
      contextTokens: r.contextTokens ?? null,
      killable: session.kind !== "bg",
      stale: r.recapAt !== undefined && session.lastPromptAt !== undefined && r.recapAt < session.lastPromptAt,
    });
  });
  return { sessions };
}

async function collectRecaps(entries: readonly DisplayEntry[]): Promise<Map<string, Recap>> {
  const out = new Map<string, Recap>();
  const paths = new Set<string>();
  await Promise.all(
    entries.map(async ({ session }) => {
      const path = await resolveTranscriptPath(session, claudeHomeFor(session.origin));
      if (!path) return;
      const readable = toReadablePath(path, session.origin);
      paths.add(readable);
      out.set(session.sessionId, await readRecap(readable));
    }),
  );
  const ids = new Set(entries.map((e) => e.session.sessionId));
  pruneRecapCaches(paths, ids);
  pruneProcessCache(ids);
  return out;
}

let inflight: Promise<{ sessions: OverviewSession[] }> | undefined;

function buildLivePayload(deps: OverviewDeps): Promise<{ sessions: OverviewSession[] }> {
  inflight ??= (async () => {
    const entries = deps.getEntries();
    const recaps = await collectRecaps(entries.filter((e) => e.state !== "finished"));
    return buildSessionsPayload(entries, deps.getSlotCount(), recaps);
  })().finally(() => {
    inflight = undefined;
  });
  return inflight;
}

const ALLOWED_HOSTS = new Set([`127.0.0.1:${OVERVIEW_PORT}`, `localhost:${OVERVIEW_PORT}`]);

/** Loopback hardening: rejects DNS-rebinding (foreign Host) and browser requests (Origin set). */
export function checkRequestAllowed(headers: { host?: string; origin?: string }): boolean {
  return headers.origin === undefined && headers.host !== undefined && ALLOWED_HOSTS.has(headers.host);
}

/** Starts the loopback HTTP API consumed by the Overview window. Never throws:
 *  a bind failure is logged and the plugin keeps running without it. */
export function startOverviewServer(deps: OverviewDeps): Server {
  const server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (!checkRequestAllowed(req.headers)) return send(403, { error: "forbidden" });
    handle(req.method ?? "", req.url ?? "", deps, send).catch((err) => {
      streamDeck.logger.error("overview request failed", err);
      send(500, { error: "internal" });
    });
  });
  server.on("error", (err) => streamDeck.logger.error(`overview server error: ${err.message}`));
  server.listen(OVERVIEW_PORT, "127.0.0.1", () => {
    streamDeck.logger.info(`overview server listening on 127.0.0.1:${OVERVIEW_PORT}`);
  });
  return server;
}

function findLiveEntry(deps: OverviewDeps, sessionId: string): DisplayEntry | undefined {
  return deps.getEntries().find((e) => e.session.sessionId === sessionId && e.state !== "finished");
}

export async function handle(
  method: string,
  url: string,
  deps: OverviewDeps,
  send: (status: number, body: unknown) => void,
): Promise<void> {
  const path = url.split("?")[0];
  if (method === "GET" && path === "/sessions") {
    send(200, await buildLivePayload(deps));
    return;
  }
  const focusMatch = /^\/focus\/([^/]+)$/.exec(path);
  if (method === "POST" && focusMatch) {
    const sessionId = decodeURIComponent(focusMatch[1]);
    const entry = findLiveEntry(deps, sessionId);
    if (!entry) return send(404, { error: "unknown session" });
    const { cwd, label, pid, terminal, origin } = entry.session;
    send(200, await focusTerminalForSession({ cwd, label, pid, terminal, origin }));
    return;
  }
  const detailsMatch = /^\/sessions\/([^/]+)\/details$/.exec(path);
  if (method === "GET" && detailsMatch) {
    const sessionId = decodeURIComponent(detailsMatch[1]);
    const entry = findLiveEntry(deps, sessionId);
    if (!entry) return send(404, { error: "unknown session" });
    send(200, await getProcessDetails(sessionId, entry.session.pid, entry.session.origin));
    return;
  }
  const killMatch = /^\/kill\/([^/]+)$/.exec(path);
  if (method === "POST" && killMatch) {
    const sessionId = decodeURIComponent(killMatch[1]);
    const entry = findLiveEntry(deps, sessionId);
    if (!entry) return send(404, { error: "unknown session" });
    if (entry.session.kind === "bg") return send(409, { ok: false, error: "not-killable" });
    try {
      await deps.killSession(entry.session.pid, sessionId, entry.session.origin);
      send(200, { ok: true });
    } catch (err) {
      send(200, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }
  send(404, { error: "not found" });
}

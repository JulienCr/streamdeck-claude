import { test } from "node:test";
import assert from "node:assert/strict";
import type { DisplayEntry } from "./state-tracker.js";

process.env.WSL_DISTRO_NAME ??= "test-distro";
const { buildSessionsPayload, checkRequestAllowed, handle } = await import("./overview-server.js");

function entry(sessionId: string, state: DisplayEntry["state"], extra: Record<string, unknown> = {}): DisplayEntry {
  return { state, session: { sessionId, label: `label-${sessionId}`, ...extra } as DisplayEntry["session"] };
}

test("payload skips finished, assigns slots by position, and maps state metadata", () => {
  const { sessions } = buildSessionsPayload(
    [
      entry("a", "awaiting_permission", { currentTool: "Bash", lastPromptAt: 100, startedAt: 1000, lastEventAt: 2000 }),
      entry("gone", "finished"),
      entry("b", "working"),
    ],
    2,
    new Map([["a", { title: "Title A", recap: "Recap A", recapAt: 50, model: "m", branch: "b", contextTokens: 7 }]]),
  );
  assert.deepEqual(sessions.map((s) => [s.sessionId, s.slot]), [["a", 1], ["b", null]]);
  assert.deepEqual(sessions[0], {
    sessionId: "a", slot: 1, state: "awaiting_permission", stateLabel: "Permission ?",
    accent: "#f59e0b", group: "attention", tool: "Bash", title: "Title A",
    recap: "Recap A", recapAt: 50, stale: true,
    startedAt: 1000, lastActivityAt: 2000, model: "m", branch: "b", contextTokens: 7, killable: true,
  });
  assert.equal(sessions[1].title, "label-b");
  assert.equal(sessions[1].recap, null);
  assert.equal(sessions[1].recapAt, null);
  assert.equal(sessions[1].stale, false);
  assert.equal(sessions[1].tool, null);
  assert.deepEqual(
    [sessions[1].startedAt, sessions[1].lastActivityAt, sessions[1].model, sessions[1].branch, sessions[1].contextTokens],
    [null, null, null, null, null],
  );
});

test("stale is false when the recap is newer than the last prompt", () => {
  const { sessions } = buildSessionsPayload(
    [entry("a", "idle", { lastPromptAt: 10 })], 1, new Map([["a", { recap: "r", recapAt: 20 }]]),
  );
  assert.equal(sessions[0].stale, false);
  assert.equal(sessions[0].group, "idle");
});

test("checkRequestAllowed: only exact loopback Host and no Origin", () => {
  assert.equal(checkRequestAllowed({ host: "127.0.0.1:53977" }), true);
  assert.equal(checkRequestAllowed({ host: "localhost:53977" }), true);
  assert.equal(checkRequestAllowed({ host: "evil.com:53977" }), false);
  assert.equal(checkRequestAllowed({ host: "127.0.0.1" }), false);
  assert.equal(checkRequestAllowed({}), false);
  assert.equal(checkRequestAllowed({ host: "127.0.0.1:53977", origin: "http://evil.com" }), false);
});

function run(method: string, url: string, entries: DisplayEntry[], killed: string[] = []) {
  let out: { status: number; body: unknown } | undefined;
  return handle(method, url, {
    getEntries: () => entries,
    getSlotCount: () => 4,
    killSession: async (_pid, id) => { killed.push(id); },
  }, (status, body) => { out = { status, body }; }).then(() => out!);
}

test("bg sessions are not killable: payload flag and 409 on /kill", async () => {
  const entries = [entry("bg1", "bg_working", { kind: "bg", pid: 1 }), entry("i1", "idle", { kind: "interactive", pid: 2 })];
  const { sessions } = buildSessionsPayload(entries, 4, new Map());
  assert.deepEqual(sessions.map((x) => x.killable), [false, true]);
  const killed: string[] = [];
  const r = await run("POST", "/kill/bg1", entries, killed);
  assert.deepEqual(r, { status: 409, body: { ok: false, error: "not-killable" } });
  assert.deepEqual(killed, []);
  assert.equal((await run("POST", "/kill/i1", entries, killed)).status, 200);
  assert.deepEqual(killed, ["i1"]);
});

test("finished entries are unknown to /kill, /focus and /details", async () => {
  const entries = [entry("f", "finished", { pid: 3 })];
  for (const [m, u] of [["POST", "/kill/f"], ["POST", "/focus/f"], ["GET", "/sessions/f/details"]]) {
    assert.equal((await run(m, u, entries)).status, 404, u);
  }
});

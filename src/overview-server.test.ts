import { test } from "node:test";
import assert from "node:assert/strict";
import type { DisplayEntry } from "./state-tracker.js";

process.env.WSL_DISTRO_NAME ??= "test-distro";
const { buildSessionsPayload } = await import("./overview-server.js");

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
    startedAt: 1000, lastActivityAt: 2000, model: "m", branch: "b", contextTokens: 7,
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

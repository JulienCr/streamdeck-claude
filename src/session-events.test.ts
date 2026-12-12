import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEventLog, reduceEvents, type SessionEvent } from "./session-events.js";

function ev(event: string, extra: Partial<SessionEvent> = {}): SessionEvent {
  return { ts: 0, event, ...extra };
}

test("SessionStart[compact] mid-turn preserves state through a permission prompt", () => {
  const state = reduceEvents([
    ev("UserPromptSubmit"),
    ev("SessionStart", { source: "compact" }),
    ev("Notification", { notifType: "permission_prompt" }),
  ]);
  assert.equal(state.awaitingPermission, true);
});

test("Notification notifType handling: agent_completed ignored, undefined and elicitation_dialog set awaiting, elicitation_complete clears it", () => {
  assert.equal(
    reduceEvents([ev("UserPromptSubmit"), ev("Notification", { notifType: "agent_completed" })]).awaiting,
    false,
  );
  assert.equal(
    reduceEvents([ev("UserPromptSubmit"), ev("Notification")]).awaiting,
    true,
  );
  assert.equal(
    reduceEvents([
      ev("UserPromptSubmit"),
      ev("Notification", { notifType: "elicitation_dialog" }),
      ev("Notification", { notifType: "elicitation_complete" }),
    ]).awaiting,
    false,
  );
});

test("PostToolUseFailure[ExitPlanMode] clears awaitingPlan like PostToolUse would", () => {
  const state = reduceEvents([
    ev("UserPromptSubmit"),
    ev("PreToolUse", { tool: "ExitPlanMode" }),
    ev("PostToolUseFailure", { tool: "ExitPlanMode" }),
  ]);
  assert.equal(state.awaitingPlan, false);
});

test("SessionStart with no source still resets state", () => {
  const state = reduceEvents([
    ev("UserPromptSubmit"),
    ev("Notification", { notifType: "permission_prompt" }),
    ev("SessionStart"),
  ]);
  assert.deepEqual(state, {
    awaiting: false,
    awaitingPermission: false,
    awaitingQuestion: false,
    awaitingPlan: false,
    errored: false,
    throttled: false,
    compacting: false,
    subagentActive: false,
    bgRunning: 0,
    permissionMode: undefined,
    todos: [],
    terminal: "unknown",
    lastEventAt: 0,
  });
});

test("PermissionRequest outside a turn sets awaitingPermission", () => {
  const state = reduceEvents([ev("PermissionRequest")]);
  assert.equal(state.awaitingPermission, true);
});

test("StopFailure[rate_limit] sets throttled not errored, cleared by quota_auto_resume_fired", () => {
  const throttled = reduceEvents([ev("UserPromptSubmit"), ev("StopFailure", { errorType: "rate_limit" })]);
  assert.equal(throttled.throttled, true);
  assert.equal(throttled.errored, false);

  const resumed = reduceEvents([
    ev("UserPromptSubmit"),
    ev("StopFailure", { errorType: "rate_limit" }),
    ev("Notification", { notifType: "quota_auto_resume_fired" }),
  ]);
  assert.equal(resumed.throttled, false);

  // overloaded retries on its own and has no quota notification: a later Stop must clear it.
  const retried = reduceEvents([ev("UserPromptSubmit"), ev("StopFailure", { errorType: "overloaded" }), ev("Stop")]);
  assert.equal(retried.throttled, false);
});

test("StopFailure[server_error] sets errored not throttled", () => {
  const state = reduceEvents([ev("UserPromptSubmit"), ev("StopFailure", { errorType: "server_error" })]);
  assert.equal(state.errored, true);
  assert.equal(state.throttled, false);
});

test("PreCompact sets compacting, PostCompact and Stop clear it", () => {
  const compacting = reduceEvents([ev("UserPromptSubmit"), ev("PreCompact")]);
  assert.equal(compacting.compacting, true);

  const postCompacted = reduceEvents([ev("UserPromptSubmit"), ev("PreCompact"), ev("PostCompact")]);
  assert.equal(postCompacted.compacting, false);

  const stopped = reduceEvents([ev("UserPromptSubmit"), ev("PreCompact"), ev("Stop")]);
  assert.equal(stopped.compacting, false);
});

test("orphan SubagentStop (unknown agentId) does not end a running subagent", () => {
  const state = reduceEvents([
    ev("UserPromptSubmit"),
    ev("SubagentStart", { agentId: "a" }),
    ev("SubagentStop", { agentId: "unrelated-internal-agent" }),
  ]);
  assert.equal(state.subagentActive, true);
});

test("bgRunning survives a turn boundary and clears on the next Stop", () => {
  const afterFirstStop = reduceEvents([ev("UserPromptSubmit"), ev("Stop", { bgRunning: 1 })]);
  assert.equal(afterFirstStop.bgRunning, 1);

  const afterNextPrompt = reduceEvents([ev("UserPromptSubmit"), ev("Stop", { bgRunning: 1 }), ev("UserPromptSubmit")]);
  assert.equal(afterNextPrompt.bgRunning, 1);

  const afterSecondStop = reduceEvents([
    ev("UserPromptSubmit"), ev("Stop", { bgRunning: 1 }),
    ev("UserPromptSubmit"), ev("Stop", { bgRunning: 0 }),
  ]);
  assert.equal(afterSecondStop.bgRunning, 0);
});

test("a subagent's PermissionRequest is cleared only by that same agent's tool activity", () => {
  const clearedByOwner = reduceEvents([
    ev("UserPromptSubmit"),
    ev("PermissionRequest", { agentId: "A" }),
    ev("PreToolUse", { tool: "Bash", agentId: "B" }),
    ev("PreToolUse", { tool: "Bash", agentId: "A" }),
  ]);
  assert.equal(clearedByOwner.awaitingPermission, false);

  const notClearedByOther = reduceEvents([
    ev("UserPromptSubmit"),
    ev("PermissionRequest", { agentId: "A" }),
    ev("PreToolUse", { tool: "Bash", agentId: "B" }),
  ]);
  assert.equal(notClearedByOther.awaitingPermission, true);
});

test("legacy Subagent{Start,Stop} lines without agentId still pair +1/-1", () => {
  const bothRunning = reduceEvents([ev("UserPromptSubmit"), ev("SubagentStart"), ev("SubagentStart")]);
  assert.equal(bothRunning.subagentActive, true);

  const oneLeft = reduceEvents([ev("UserPromptSubmit"), ev("SubagentStart"), ev("SubagentStart"), ev("SubagentStop")]);
  assert.equal(oneLeft.subagentActive, true);

  const noneLeft = reduceEvents([
    ev("UserPromptSubmit"), ev("SubagentStart"), ev("SubagentStart"), ev("SubagentStop"), ev("SubagentStop"),
  ]);
  assert.equal(noneLeft.subagentActive, false);
});

test("permissionMode tracks main-thread events only, ignoring subagent-scoped mode", () => {
  const state = reduceEvents([
    ev("SessionStart"),
    ev("UserPromptSubmit", { mode: "default" }),
    ev("PreToolUse", { tool: "Bash", agentId: "sub1", mode: "bypassPermissions" }),
    ev("PreToolUse", { tool: "Bash", mode: "plan" }),
  ]);
  assert.equal(state.permissionMode, "plan");
});

test("SessionStart term is reduced into DerivedState.terminal", () => {
  const log = JSON.stringify({ ts: 1, event: "SessionStart", term: "vscode" });
  assert.equal(reduceEvents(parseEventLog(log)).terminal, "vscode");
});

test("terminal carries through a turn (UserPromptSubmit/Stop preserve it)", () => {
  const log = [
    { ts: 1, event: "SessionStart", term: "warp" },
    { ts: 2, event: "UserPromptSubmit" },
    { ts: 3, event: "Stop" },
  ]
    .map((e) => JSON.stringify(e))
    .join("\n");
  assert.equal(reduceEvents(parseEventLog(log)).terminal, "warp");
});

test("absent term defaults to 'unknown'", () => {
  const log = JSON.stringify({ ts: 1, event: "SessionStart" });
  assert.equal(reduceEvents(parseEventLog(log)).terminal, "unknown");
});

test("an unrecognised term value is coerced to 'unknown'", () => {
  const log = JSON.stringify({ ts: 1, event: "SessionStart", term: "kitty" });
  assert.equal(reduceEvents(parseEventLog(log)).terminal, "unknown");
});

test("terminal survives compaction, and a compact stamp restores it after a log wipe", () => {
  const unstamped = reduceEvents([
    ev("SessionStart", { term: "warp" }),
    ev("UserPromptSubmit"),
    ev("SessionStart", { source: "compact" }),
  ]);
  assert.equal(unstamped.terminal, "warp");

  const wiped = reduceEvents(parseEventLog(JSON.stringify({ ts: 1, event: "SessionStart", source: "compact", term: "vscode" })));
  assert.equal(wiped.terminal, "vscode");
});

test("a UTF-8 BOM (Windows PowerShell 5.1) does not drop the SessionStart term", () => {
  const log = "﻿" + JSON.stringify({ ts: 1, event: "SessionStart", term: "vscode" }) + "\r\n";
  assert.equal(reduceEvents(parseEventLog(log)).terminal, "vscode");
});

test("transcript stamp is kept across compaction and replaced by a new SessionStart", () => {
  const kept = reduceEvents([
    ev("SessionStart", { transcript: "/a.jsonl" }),
    ev("SessionStart", { source: "compact" }),
  ]);
  assert.equal(kept.transcriptPath, "/a.jsonl");
  const restamped = reduceEvents(parseEventLog(
    JSON.stringify({ ts: 1, event: "SessionStart", transcript: "/a.jsonl" }) + "\n" +
    JSON.stringify({ ts: 2, event: "SessionStart", source: "clear", transcript: "/b.jsonl" }),
  ));
  assert.equal(restamped.transcriptPath, "/b.jsonl");
  assert.equal(reduceEvents([ev("SessionStart")]).transcriptPath, undefined);
});

test("lastPromptAt is the ts of the last UserPromptSubmit", () => {
  const state = reduceEvents([
    { ts: 10, event: "UserPromptSubmit" },
    { ts: 20, event: "Stop" },
    { ts: 30, event: "UserPromptSubmit" },
  ]);
  assert.equal(state.lastPromptAt, 30);
  assert.equal(reduceEvents([ev("SessionStart")]).lastPromptAt, undefined);
});

test("currentTool tracks main-thread tools only and clears on Post/Stop/prompt", () => {
  const running = [ev("UserPromptSubmit"), ev("PreToolUse", { tool: "Bash" })];
  assert.equal(reduceEvents(running).currentTool, "Bash");
  assert.equal(reduceEvents([...running, ev("PreToolUse", { tool: "Read", agentId: "a1" })]).currentTool, "Bash");
  assert.equal(reduceEvents([...running, ev("PostToolUse", { tool: "Bash" })]).currentTool, undefined);
  assert.equal(reduceEvents([...running, ev("PostToolUseFailure", { tool: "Bash" })]).currentTool, undefined);
  assert.equal(reduceEvents([...running, ev("PostToolUse", { tool: "Read", agentId: "a1" })]).currentTool, "Bash");
  assert.equal(reduceEvents([...running, ev("Stop")]).currentTool, undefined);
  assert.equal(reduceEvents([...running, ev("StopFailure")]).currentTool, undefined);
  assert.equal(reduceEvents([...running, ev("UserPromptSubmit")]).currentTool, undefined);
});

test("lastEventAt is the ts of the last event, undefined for an empty log", () => {
  assert.equal(reduceEvents([{ ts: 10, event: "UserPromptSubmit" }, { ts: 25, event: "Stop" }]).lastEventAt, 25);
  assert.equal(reduceEvents([]).lastEventAt, undefined);
});

test("parseEventLog replays lines by ts, so async hooks that land out of order still reduce right", () => {
  // The PreToolUse that raised the prompt was written after its PermissionRequest.
  const log = [
    { ts: 1, event: "UserPromptSubmit" },
    { ts: 3, event: "PermissionRequest" },
    { ts: 2, event: "PreToolUse", tool: "Bash" },
  ].map((l) => JSON.stringify(l)).join("\n");
  const events = parseEventLog(log);
  assert.deepEqual(events.map((e) => e.ts), [1, 2, 3]);
  assert.equal(reduceEvents(events).awaitingPermission, true);
});

test("parseEventLog keeps file order for equal ts", () => {
  const log = [
    { ts: 5, event: "PreToolUse", tool: "AskUserQuestion" },
    { ts: 5, event: "PostToolUse", tool: "AskUserQuestion" },
  ].map((l) => JSON.stringify(l)).join("\n");
  assert.deepEqual(parseEventLog(log).map((e) => e.event), ["PreToolUse", "PostToolUse"]);
});

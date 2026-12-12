// Claude Code hook bridge for the streamdeck-claude plugin (native Windows, Node).
// Mirrors notification.ps1 / notification.sh: appends one JSON line per hook fire
// to %USERPROFILE%\.claude\sessions\<sid>.events.ndjson, with the same fields.
// The plugin replays the log through src/session-events.ts.
//
// Why Node instead of notification.ps1: powershell.exe can take seconds to start,
// and a synchronous hook adds that to every tool call. node starts in a fraction of
// that, and install-hook-native.mjs registers it with "async": true so Claude Code
// never waits for it (the plugin sorts the log by ts to absorb reordering).
//
// Wired up via %USERPROFILE%\.claude\settings.json by `pnpm install:hook:native`.
// Nothing is copied: the hook command runs this file from the repo.
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const done = () => { process.stdout.write("{}"); process.exit(0); };

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { raw += c; });
process.stdin.on("end", () => {
  try { run(raw); } catch { /* never fail the hook */ }
  done();
});

function run(payload) {
  if (!payload) return;
  let obj;
  try { obj = JSON.parse(payload); } catch { return; }
  const sid = obj.session_id;
  const event = obj.hook_event_name;
  if (!sid || !event) return;

  const dir = join(process.env.USERPROFILE || homedir(), ".claude", "sessions");
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `${sid}.events.ndjson`);

  if (event === "SessionEnd") { rmSync(target, { force: true }); return; }
  if (event === "SessionStart" && obj.source !== "compact") writeFileSync(target, "");

  const e = process.env;
  let term;
  if (event === "SessionStart") {
    if (e.TERM_PROGRAM === "vscode" || e.VSCODE_PID || e.VSCODE_GIT_IPC_HANDLE) term = "vscode";
    else if (e.TERM_PROGRAM === "WarpTerminal") term = "warp";
    else if (e.TERM_PROGRAM === "iTerm.app") term = "iterm";
    else term = "other";
  }

  const entry = { ts: Date.now(), event };
  if (obj.tool_name) entry.tool = obj.tool_name;
  if (obj.notification_type) entry.notifType = obj.notification_type;
  if (obj.source) entry.source = obj.source;
  if (obj.error_type) entry.errorType = obj.error_type;
  if (obj.agent_id) entry.agentId = obj.agent_id;
  if (obj.agent_type) entry.agentType = obj.agent_type;
  if (obj.permission_mode) entry.mode = obj.permission_mode;
  if (term) entry.term = term;
  if (event === "SessionStart" && obj.transcript_path) entry.transcript = obj.transcript_path;
  if (obj.tool_name === "TodoWrite") {
    const todos = obj.tool_input?.todos;
    entry.todos = Array.isArray(todos) ? todos.map((t) => String(t?.status)) : [];
  }
  if ((event === "Stop" || event === "SubagentStop") && "background_tasks" in obj) {
    const bg = Array.isArray(obj.background_tasks) ? obj.background_tasks : [];
    entry.bgRunning = bg.filter((t) => t?.status === "running").length;
  }
  appendFileSync(target, JSON.stringify(entry) + "\n");
}

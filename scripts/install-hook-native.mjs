// Native-Windows counterpart of install-hook.sh: registers hooks/notification.mjs
// in %USERPROFILE%\.claude\settings.json for every event the state machine in
// src/session-events.ts handles. No bash, jq or WSL needed, only node.
//
// Every entry is registered with "async": true, so Claude Code never waits for
// the hook (see the header of hooks/notification.mjs).
//
// Idempotent: earlier streamdeck-claude entries (any notification.ps1/.sh/.mjs)
// are pruned first. Backs settings.json up once per day before writing.
//
// Usage: pnpm install:hook:native            (install / refresh)
//        pnpm install:hook:native --remove   (uninstall)
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

// Keep in sync with the merge list in install-hook.sh.
const EVENTS = [
  "SessionStart", "Notification", "PermissionRequest", "PreToolUse", "PostToolUse",
  "PostToolUseFailure", "PreCompact", "PostCompact", "Stop", "StopFailure",
  "UserPromptSubmit", "SubagentStart", "SubagentStop", "SessionEnd",
];
const OURS = /streamdeck-claude.*notification\.(ps1|sh|mjs)/;

const remove = process.argv.includes("--remove");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Forward slashes: Claude Code's Windows hook runner strips backslashes (see install-hook.sh).
const hookPath = join(root, "hooks", "notification.mjs").replace(/\\/g, "/");
const command = `node "${hookPath}"`;

const settingsPath = join(process.env.USERPROFILE || homedir(), ".claude", "settings.json");
mkdirSync(dirname(settingsPath), { recursive: true });
if (!existsSync(settingsPath)) writeFileSync(settingsPath, "{}\n");

const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
const backup = `${settingsPath}.bak.${stamp}`;
if (!existsSync(backup)) copyFileSync(settingsPath, backup);

const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
const hooks = settings.hooks ?? {};

// Prune every earlier streamdeck-claude entry, then drop emptied matchers and events.
for (const event of Object.keys(hooks)) {
  hooks[event] = (hooks[event] ?? [])
    .map((m) => ({ ...m, hooks: (m.hooks ?? []).filter((h) => !OURS.test(h.command ?? "")) }))
    .filter((m) => m.hooks.length > 0);
  if (hooks[event].length === 0) delete hooks[event];
}

if (!remove) {
  for (const event of EVENTS) {
    (hooks[event] ??= []).push({ matcher: "", hooks: [{ type: "command", command, async: true }] });
  }
}

if (Object.keys(hooks).length > 0) settings.hooks = hooks;
else delete settings.hooks;
writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");

if (remove) {
  console.log(`Removed streamdeck-claude hooks from ${settingsPath}`);
} else {
  console.log(`Hook command:\n  ${command}`);
  console.log(`Registered (async) for: ${EVENTS.join(", ")}`);
}
console.log(`Settings: ${settingsPath}  (backup at ${backup})`);
console.log("Restart open Claude Code sessions for the change to take effect.");

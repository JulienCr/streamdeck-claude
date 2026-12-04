import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import streamDeck from "@elgato/streamdeck";
import { spawnCapture } from "./spawn-capture.js";
import { TYPES_GUARD, runPowerShell } from "./win32-raise.js";

export type LaunchResult = { ok: true } | { ok: false; error: string };

const IS_WIN = process.platform === "win32";
const PROCESS_NAME = "claude-overview";
const BIN_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  IS_WIN ? `${PROCESS_NAME}.exe` : PROCESS_NAME,
);

const CONTROL_PORT = 53978;

/** PID of the app we spawned on darwin; lost on plugin reload (see findAndRaiseDarwin). */
let childPid: number | undefined;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Connect to the app's control port, optionally send a line. false = refused/timeout. */
function sendCommand(line: string | undefined, timeoutMs = 500): Promise<boolean> {
  return new Promise((done) => {
    const sock = connect({ host: "127.0.0.1", port: CONTROL_PORT });
    const finish = (ok: boolean): void => {
      sock.destroy();
      done(ok);
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.on("error", () => finish(false));
    sock.on("connect", () => {
      if (line === undefined) return finish(true);
      sock.end(line, () => done(true));
    });
  });
}

function spawnOverview(args: string[]): number | undefined {
  const child = spawn(BIN_PATH, args, { detached: true, stdio: "ignore", windowsHide: false });
  child.on("error", (err) => streamDeck.logger.error(`overview spawn failed: ${err.message}`));
  child.unref();
  return child.pid;
}

/** Start the app hidden at plugin startup unless an instance already answers. win32 only. */
export async function startResidentOverview(): Promise<void> {
  if (!IS_WIN) return;
  if (await sendCommand(undefined)) return;
  if (!existsSync(BIN_PATH)) {
    streamDeck.logger.warn(`overview binary missing: ${BIN_PATH}`);
    return;
  }
  const pid = spawnOverview(["--background"]);
  streamDeck.logger.info(`overview resident spawned pid=${pid}`);
}

/**
 * Show the overview window/panel: `show` over the control port, else spawn with --show.
 * @returns ok=false with a user-facing reason when the binary is missing.
 */
export async function launchOrRaiseOverview(): Promise<LaunchResult> {
  if (await sendCommand("show\n")) {
    if (IS_WIN) {
      await new Promise((r) => setTimeout(r, 150));
      await raiseByNameWin();
    }
    return { ok: true };
  }

  if (!IS_WIN) {
    if (childPid !== undefined && (!isAlive(childPid) || !(await isOverviewProcess(childPid)))) childPid = undefined;
    if (childPid !== undefined) {
      await raiseDarwin(childPid);
      return { ok: true };
    }
    if (await findAndRaiseDarwin()) return { ok: true };
  }

  if (!existsSync(BIN_PATH)) {
    return { ok: false, error: `${BIN_PATH} not found - run pnpm build:overview` };
  }
  const pid = spawnOverview(IS_WIN ? ["--show"] : []);
  if (!IS_WIN) childPid = pid;
  streamDeck.logger.info(`overview spawned pid=${pid}`);
  return { ok: true };
}

/** Look the process up by name and raise it (past the foreground lock). */
async function raiseByNameWin(): Promise<boolean> {
  const r = await runPowerShell(raiseScriptWin(`Get-Process ${PROCESS_NAME} -ErrorAction SilentlyContinue`), 4000);
  if (!r.ok) {
    streamDeck.logger.warn(`overview raise failed: ${r.error}`);
    return false;
  }
  return /found=1/.test(r.out);
}

/**
 * Same AttachThreadInput dance as vscode-focus-win.ts: the plugin does not own
 * the foreground lock on a deck key press, so a bare SetForegroundWindow is refused.
 * Emits `OK found=0` when no process matches so the caller can spawn instead.
 */
function raiseScriptWin(getProcess: string): string {
  return `${TYPES_GUARD}
$p = ${getProcess} | Select-Object -First 1
if (-not $p) { Write-Output "OK found=0"; exit 0 }
$h = $p.MainWindowHandle
if ($h -eq [IntPtr]::Zero) { Write-Output "OK found=1 nowindow"; exit 0 }
$cur = [W]::GetCurrentThreadId()
$dummy = [uint32]0
$fg = [W]::GetWindowThreadProcessId([W]::GetForegroundWindow(), [ref]$dummy)
$attached = $false
if ($fg -ne $cur) { $attached = [W]::AttachThreadInput($fg, $cur, $true) }
[W]::ShowWindow($h, 9) | Out-Null
[W]::BringWindowToTop($h) | Out-Null
$sfw = [W]::SetForegroundWindow($h)
Start-Sleep -Milliseconds 60
if ($attached) { [W]::AttachThreadInput($fg, $cur, $false) | Out-Null }
Write-Output ("OK found=1 attach={0} sfw={1}" -f $attached, $sfw)
`;
}

/** Guards against PID reuse: the recorded pid must still be our app. */
async function isOverviewProcess(pid: number): Promise<boolean> {
  const r = await spawnCapture("ps", ["-p", String(pid), "-o", "comm="], { timeoutMs: 2000 });
  return r.code === 0 && r.stdout.trim().endsWith(PROCESS_NAME);
}

async function findAndRaiseDarwin(): Promise<boolean> {
  const r = await spawnCapture("pgrep", ["-x", PROCESS_NAME], { timeoutMs: 2000 });
  const pid = Number.parseInt(r.stdout.trim().split(/\s+/)[0] ?? "", 10);
  if (!Number.isFinite(pid)) return false;
  childPid = pid;
  await raiseDarwin(pid);
  return true;
}

async function raiseDarwin(pid: number): Promise<void> {
  const script = `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`;
  const r = await spawnCapture("osascript", ["-e", script], { timeoutMs: 3000 });
  if (r.code !== 0) streamDeck.logger.warn(`overview raise failed: ${r.err ?? r.stderr.trim()}`);
}

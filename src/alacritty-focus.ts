import { platform } from "node:os";
import type { SessionOrigin } from "./sessions.js";
import type { FocusResult } from "./terminal-focus.js";
import { pickAlacrittyWindow } from "./alacritty-window-match.js";
import { raiseWindowScript, runPowerShell } from "./win32-raise.js";

export interface AlacrittyTarget {
  /** Session label (the name Claude Code writes into the window title). */
  label: string;
  /** Claude Code pid. Only meaningful for windows-origin sessions. */
  pid: number;
  origin: SessionOrigin;
}

export interface AlacrittyWindow {
  hwnd: string;
  title: string;
}

/**
 * Bring the Alacritty window hosting a session to the foreground (Windows only).
 *
 * Windows-native Claude runs under alacritty.exe, so the session pid is walked up
 * the process tree to its host Alacritty process, and only that process's windows
 * are considered. WSL-origin sessions have no Windows-visible ancestry, so every
 * alacritty.exe window is a candidate and the session name decides.
 */
export async function focusAlacrittyWindowForSession(t: AlacrittyTarget): Promise<FocusResult> {
  if (platform() !== "win32") return { matched: false, reason: "unsupported-platform" };

  const list = await findAlacrittyWindows(t.origin === "windows" ? t.pid : null);
  if (!list.ok) return { matched: false, reason: `enumerate-failed: ${list.error}` };
  if (list.windows.length === 0) return { matched: false, reason: "no-alacritty-windows" };

  const best = pickAlacrittyWindow(t.label, list.windows);
  if (!best) return { matched: false, reason: `no-match (windows=${list.windows.length})` };

  const raised = await runPowerShell(raiseWindowScript(best.hwnd), 3000);
  if (!raised.ok) return { matched: false, reason: `raise-failed: ${raised.error}` };
  return { matched: true, reason: `raised hwnd=${best.hwnd} title="${best.title}" [${raised.out}]` };
}

/**
 * Titled, visible top-level windows of the target Alacritty process(es).
 * `claudePid` = null means "all alacritty.exe processes" (WSL-origin sessions).
 */
export async function findAlacrittyWindows(
  claudePid: number | null,
): Promise<{ ok: true; windows: AlacrittyWindow[] } | { ok: false; error: string }> {
  const r = await runPowerShell(buildEnumerateScript(claudePid), 6000);
  if (!r.ok) return { ok: false, error: r.error };
  const windows: AlacrittyWindow[] = [];
  for (const line of r.out.split(/\r?\n/)) {
    const parts = line.split("\t");
    if (parts[0] !== "OK" || parts.length < 3) continue;
    windows.push({ hwnd: parts[1], title: parts.slice(2).join("\t") });
  }
  return { ok: true, windows };
}

/**
 * Emits `OK<TAB>hwnd<TAB>title` per visible window, then `OK END`. The ancestor
 * walk is capped at 40 hops and stops at the root, so a cycle or a dead parent
 * cannot loop forever.
 */
export function buildEnumerateScript(claudePid: number | null): string {
  const pid = claudePid && claudePid > 0 ? Math.trunc(claudePid) : 0;
  // UTF-8 stdout: window titles carry glyphs (Claude's ✳ spinner) that the default
  // console codepage turns into "?", which would break the exact label match.
  return `$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
if (-not ('AlaEnum' -as [type])) {
Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public class AlaEnum {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  public static List<string> List(uint want) {
    var r = new List<string>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == want && IsWindowVisible(h)) {
        int n = GetWindowTextLength(h);
        var sb = new StringBuilder(n + 1);
        GetWindowText(h, sb, n + 1);
        r.Add(h.ToInt64() + "\\t" + sb.ToString());
      }
      return true;
    }, IntPtr.Zero);
    return r;
  }
}
'@
}
$rows = @{}
Get-CimInstance Win32_Process | ForEach-Object { $rows[[int]$_.ProcessId] = $_ }
$targets = @()
if (${pid} -gt 0) {
  $cur = ${pid}
  for ($i = 0; $i -lt 40 -and $rows.ContainsKey($cur); $i++) {
    $pp = [int]$rows[$cur].ParentProcessId
    if ($rows.ContainsKey($pp) -and $rows[$pp].Name -ieq 'alacritty.exe') { $targets += $pp; break }
    if ($pp -eq $cur) { break }
    $cur = $pp
  }
} else {
  $targets = @($rows.Values | Where-Object { $_.Name -ieq 'alacritty.exe' } | ForEach-Object { [int]$_.ProcessId })
}
foreach ($tp in $targets) {
  foreach ($line in [AlaEnum]::List([uint32]$tp)) { Write-Output ('OK' + [char]9 + $line) }
}
Write-Output 'OK END'
`;
}

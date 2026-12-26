import { spawnCapture } from "./spawn-capture.js";

/**
 * Add-Type bundle shared by every Win32 window-raise path.
 *
 * `MOUSEINPUT` is unused but must stay in the union: it is wider than `KEYBDINPUT`,
 * and without it `sizeof(INPUT)` is wrong for `SendInput`.
 */
export const TYPES_GUARD = `if (-not ('W' -as [type])) {
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint t1, uint t2, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public uint type; public InputUnion u; }
  [DllImport("user32.dll", SetLastError=true)]
  public static extern uint SendInput(uint n, INPUT[] inputs, int cb);
  public static void CtrlVk(ushort vk) {
    INPUT[] arr = new INPUT[4];
    arr[0].type = 1; arr[0].u.ki.wVk = 0x11;
    arr[1].type = 1; arr[1].u.ki.wVk = vk;
    arr[2].type = 1; arr[2].u.ki.wVk = vk;    arr[2].u.ki.dwFlags = 2;
    arr[3].type = 1; arr[3].u.ki.wVk = 0x11;  arr[3].u.ki.dwFlags = 2;
    SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
  }
}
'@
}`;

/**
 * PowerShell that raises a known HWND to the foreground. Attaches our input
 * queue to the current foreground's so the foreground lock transfers (the
 * plugin is a Stream Deck child and a bare SetForegroundWindow is refused).
 * Raise only: no keystroke is sent. Needs `TYPES_GUARD` (included here).
 */
export function raiseWindowScript(hwnd: string): string {
  return `${TYPES_GUARD}
$h = [IntPtr]([int64]${hwnd})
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
Write-Output ("OK attach={0} sfw={1} h={2}" -f $attached, $sfw, $h)
`;
}

/**
 * Run a PowerShell script via `-EncodedCommand`: stdin mode (`-Command -`) silently
 * swallows scripts containing multi-line here-strings (the Add-Type block).
 *
 * Text output and silenced progress keep the CLIXML wrapper from displacing the
 * trailing `OK` line that signals success. `out` is the full stdout, for tracing.
 */
export async function runPowerShell(
  script: string,
  timeoutMs: number,
): Promise<{ ok: true; out: string } | { ok: false; error: string }> {
  const wrapped = "$ProgressPreference = 'SilentlyContinue'\n" + script;
  const encoded = Buffer.from(wrapped, "utf16le").toString("base64");

  const r = await spawnCapture(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", encoded],
    { timeoutMs },
  );
  if (r.timedOut) return { ok: false, error: "timeout" };
  if (r.err) return { ok: false, error: `spawn: ${r.err}` };
  const out = r.stdout.trim();
  const err = r.stderr.trim();
  if (r.code !== 0) return { ok: false, error: err || out || `exit-${r.code}` };
  if (out.includes("ERROR:")) return { ok: false, error: out };
  if (/^OK(\s|$)/m.test(out)) return { ok: true, out };
  return { ok: false, error: err ? `stderr: ${err}` : `no-OK-marker: ${out || "(empty)"}` };
}

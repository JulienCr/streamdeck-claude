# streamdeck-claude

> A Stream Deck plugin that mirrors live [Claude Code](https://github.com/anthropics/claude-code) CLI session state on as many keys as you assign it.

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20WSL-lightgrey.svg)](#compatibility)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933.svg)](https://nodejs.org)
[![Stream Deck](https://img.shields.io/badge/Stream%20Deck-%E2%89%A56.5-black.svg)](https://www.elgato.com/stream-deck)

Each running `claude` CLI session lights up one key on your deck — project name, current state, animated when it's working, pulsing when it needs you. Press a key to copy the session's `cwd` to your clipboard and, when possible, bring its terminal to the foreground.

## State gallery

| | State | Meaning |
|---|---|---|
| <img src="icons/working.svg" width="64" alt="working"> | `working` | Claude is generating / running tools |
| <img src="icons/subagent.svg" width="64" alt="subagent"> | `subagent` | Claude has delegated to a subagent (parent waiting) |
| <img src="icons/idle.svg" width="64" alt="idle"> | `idle` | Claude is waiting for your next prompt |
| <img src="icons/awaiting.svg" width="64" alt="awaiting"> | `awaiting` | Permission prompt — your turn |
| <img src="icons/awaiting_plan.svg" width="64" alt="awaiting_plan"> | `awaiting_plan` | `ExitPlanMode` was called — plan approval pending |
| <img src="icons/compacting.svg" width="64" alt="compacting"> | `compacting` | Claude is compacting its context — nothing to do |
| <img src="icons/throttled.svg" width="64" alt="throttled"> | `throttled` | Rate-limited / overloaded — auto-retrying, nothing to do |
| <img src="icons/error.svg" width="64" alt="error"> | `error` | Last turn failed (auth / server error) |
| <img src="icons/finished.svg" width="64" alt="finished"> | `finished` | Session just ended (visible ~3 s, then drops) |
| <img src="icons/empty.svg" width="64" alt="empty"> | `empty` | No session in this slot |

## Badges

Two subtle overlays ride on top of any interactive-session state, so they're visible whatever the icon underneath:

| | Badge | Meaning |
|---|---|---|
| <img src="icons/badge-bg-running.svg" width="64" alt="background tasks running"> | `+N` (left edge) | N background tasks (subagents launched in the background, or shells) are still running — the session isn't actually done even if it looks idle |
| <img src="icons/badge-bypass.svg" width="64" alt="bypassPermissions mode"> | Bottom edge of the border, soft red | Session is in `bypassPermissions` mode — every tool call runs unconfirmed |
| <img src="icons/badge-plan.svg" width="64" alt="plan mode"> | Bottom edge of the border, violet | Session is in `plan` mode |
| <img src="icons/badge-both.svg" width="64" alt="both badges"> | both | Both badges can appear together |

Other permission modes (`default`, `acceptEdits`, `auto`, `dontAsk`) keep the default border — only the two worth a glance at a distance. Background (`bg_*`) sessions get a grey bottom edge.

## Features

- **Live per-session state** — sessions auto-fill the slots in start-time order; excess sessions beyond the slot count are simply not displayed.
- **Press → copy `cwd`** to clipboard and, when possible, bring the terminal to the foreground:
  - **Warp** — focuses the matching Warp tab (macOS and Windows). See [`docs/warp-focus.md`](docs/warp-focus.md).
  - **VS Code** — raises the VS Code window whose workspace matches the session
    (WSL-remote or native; macOS and Windows). Window-level only — it can't pick
    a specific integrated-terminal tab. See [`docs/vscode-focus.md`](docs/vscode-focus.md).
  If no match is found, the clipboard copy still happens so you can paste the path.
- **Long-press (≥500 ms) → reset that session's state log** — useful if a stuck `awaiting` lingers.
- **Setup key** — wipes all event logs and re-renders every slot in one press. Also self-checks the hook registration: if it's stale or missing (icons would silently break — e.g. a permission padlock that never clears), the key shows an amber **HOOKS** warning. Fix with `pnpm install:hook` (or `pnpm install:hook:native` on native Windows), then reload.
- **Overview key** — opens the Claude Overview window (or raises it if already running). Needs the binary: `pnpm build:overview` (needs Rust; on WSL it builds with the Windows `cargo.exe`).

## Compatibility

| | Support |
|---|---|
| **Stream Deck app** | macOS 12+, Windows 10+ (Stream Deck app ≥ 6.5) |
| **Claude CLI host** | macOS, Linux, WSL, Windows-native — sessions on any of these show up |
| **Stream Deck app on Linux** | Not supported — Elgato doesn't ship a Linux app |
| **Node.js** | ≥ 20 (bundled into the plugin runtime by the Stream Deck app) |
| **Terminal integration** | Warp tab focus + VS Code window raise on macOS + Windows; clipboard copy works with any terminal |

## Install

Prereqs everywhere: [pnpm](https://pnpm.io), Node.js 20+, an Elgato Stream Deck with the SD app installed. macOS and WSL also need `jq` and `perl`.

### macOS

```bash
pnpm install
pnpm build
pnpm install:hook        # add hooks to ~/.claude/settings.json
pnpm sd:link             # symlink .sdPlugin into ~/Library/Application Support/com.elgato.StreamDeck/Plugins/
pnpm sd:validate
# Quit + relaunch the Stream Deck app so it picks up the new plugin.
```

For Warp tab focus and VS Code window raise, macOS will prompt to allow Stream Deck under *System Settings → Privacy & Security → Accessibility* on the first key press. Decline and the focus is silently skipped — clipboard copy still works.

### WSL + Windows

Extra prereq: Windows Developer Mode enabled (so `mklink /D` works without admin).

```bash
pnpm install
pnpm sd:dev                   # enable Stream Deck developer mode (one-time)
pnpm build
pnpm install:hook             # WSL ~/.claude/settings.json
pnpm install:hook:windows     # Windows %USERPROFILE%\.claude\settings.json
pnpm sd:link                  # mklink /D into the Windows-side Plugins dir
pnpm sd:validate
```

`WSL_DISTRO_NAME` is auto-detected and baked into the bundle at build time. To target a different distro, set it in your shell before `pnpm build`.

For Warp tab focus on Windows, install `sqlite3` if you don't have it: `winget install SQLite.SQLite`.

After linking, **quit + relaunch the Stream Deck app** (right-click tray icon → Quit). The "Claude Sessions" category appears in the action list.

### Windows (native, no WSL)

For Claude Code running natively on Windows (the CLI or the VS Code extension). Needs only Node.js 20+ and pnpm: no WSL, bash, `jq` or Developer Mode. Run from PowerShell or cmd:

```powershell
pnpm install
pnpm build
pnpm install:hook:native                                      # %USERPROFILE%\.claude\settings.json
pnpm sd:link:native                                           # junction into %APPDATA%\Elgato\StreamDeck\Plugins
pnpm exec streamdeck validate com.julien.claudesessions.sdPlugin
```

Then quit + relaunch the Stream Deck app as above. `pnpm install:hook:native --remove` and `pnpm sd:link:native --unlink` undo the two steps.

The native hook is `hooks/notification.mjs` (Node) rather than `notification.ps1`: `powershell.exe` can take seconds to start, which a synchronous hook adds to every tool call. The installer registers it with `"async": true`, so Claude Code never waits on it; the plugin replays each log sorted by timestamp, so out-of-order lines don't matter.

The plugin looks at WSL sessions only when a WSL distro is installed (it checks `HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss` once at startup). Without that check, polling `\\wsl.localhost` paths on a PC without WSL makes Windows pop up its WSL installer.

## Usage

Drag **Claude Session Slot** onto as many keys as you want to dedicate to live sessions. The plugin orders them by deck position (top-to-bottom, left-to-right). Optionally, drag the **Claude Setup** action onto one more key as a maintenance button, and **Claude Overview** on one more for the overview window.

Run `claude` in a terminal — the first slot fills with the project name, amber while working, blue when idle. Open `claude` in another `cwd` and slot 2 lights up.

## Development

```bash
pnpm watch                    # rebuild + auto-reload the plugin on each change
pnpm sd:reload                # touch the reload trigger to respawn the plugin (~1 s)
```

Logs land at `%APPDATA%\Elgato\StreamDeck\Plugins\com.julien.claudesessions.sdPlugin\logs\` (Windows) or `~/Library/Logs/ElgatoStreamDeck/com.julien.claudesessions.sdPlugin/` (macOS). Full script reference and verification checklist in [`docs/development.md`](docs/development.md).

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — session discovery, hook event → state machine, path/UNC resolution, render pipeline
- [`docs/development.md`](docs/development.md) — full pnpm scripts, end-to-end verification, tweaks
- [`docs/warp-focus.md`](docs/warp-focus.md) — Warp focus internals, per-OS quirks, failure modes
- [`docs/vscode-focus.md`](docs/vscode-focus.md) — VS Code window focus, matching algorithm, failure modes

## License

Code is MIT — see [`LICENSE`](LICENSE).

The Clawd mascot used in the `idle` state — `assets/clawd/*.svg` and the renderer at `src/icons/motifs.ts::clawdIdleLook` — is derived from [rullerzhou-afk/clawd-on-desk](https://github.com/rullerzhou-afk/clawd-on-desk) and is licensed under **AGPL-3.0**. See [`com.julien.claudesessions.sdPlugin/assets/clawd/NOTICE.md`](com.julien.claudesessions.sdPlugin/assets/clawd/NOTICE.md) for the full attribution.

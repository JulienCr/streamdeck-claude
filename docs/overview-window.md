# Overview window — spec

A Stream Deck key opens a native window that lists every live Claude Code session, grouped by
whether it needs the user, each with the one-paragraph recap Claude Code already writes. Status:
**spec validated 2026-12-04, not implemented.**

## Trigger

- New action `com.julien.claudesessions.overview` (third action, alongside `slot` and `setup`).
- First press: the plugin spawns the overview app and keeps its PID.
- Later presses: if that PID is alive, the plugin raises its window — `win32-raise.ts` on
  Windows (a background process cannot take the foreground by itself), AppleScript `activate`
  on macOS. Otherwise it spawns it again. Single instance, never a toggle.

## Plugin side (TypeScript)

The plugin stays the single source of truth: the app never reads session files and never
re-implements `reduceEvents`.

### HTTP endpoint

Bound to `127.0.0.1:53977`, plugin lifetime. Requests whose `Host` is not `127.0.0.1:53977`/`localhost:53977`, or that carry an `Origin` header, get 403.

- `GET /sessions` — every live session (not only those with a key):

  ```jsonc
  {
    "sessions": [{
      "sessionId": "…",
      "slot": 1,                    // null when the session has no key
      "state": "awaiting_permission",
      "stateLabel": "Permission ?",
      "accent": "#f59e0b",          // from STATES in src/icons/states.ts
      "group": "attention",         // "attention" | "working" | "idle"
      "tool": "Bash",               // current tool name, null when none
      "title": "Fenêtre des sessions en Rust", // ai-title, else session name
      "recap": "On cadre une fenêtre…",        // null when none yet
      "recapAt": 1796340715711,     // ms epoch, null with recap
      "stale": true,                // recap older than the last UserPromptSubmit
      "startedAt": 1796300000000,   // ms epoch from <pid>.json, null when unknown
      "lastActivityAt": 1796340700000, // ts of the last NDJSON event, else startedAt
      "model": "claude-opus-4-7",   // last main-thread assistant entry, null when unknown
      "branch": "feat/overview-window", // gitBranch of that entry, null when unknown
      "contextTokens": 183000,      // input + cache_read + cache_creation, null when unknown
      "killable": true              // false for bg (shared daemon) sessions
    }]
  }
  ```

- `POST /focus/<sessionId>` — runs the same terminal-focus path as a slot key press
  (`terminal-focus.ts`). 404 on unknown id.
- `GET /sessions/<sessionId>/details` — on-demand only (the app calls it on hover), never from the
  tick: `{ "memoryBytes": 812345678, "processCount": 14 }`. Resident memory of the claude process
  plus all its descendants; `memoryBytes` and `processCount` are `null` on failure or when the root pid is not found. Cached 5 s per session. WSL origin
  walks `/proc` (UNC on a win32 host); Windows origin runs one PowerShell `Get-CimInstance
  Win32_Process`; macOS uses `ps -A -o pid=,ppid=,rss=`. 404 on unknown id.
- `POST /kill/<sessionId>` — same path as the slot kill (`killSession`, then a tick refresh).
  `{ "ok": true }` or `{ "ok": false, "error": "…" }`; 404 on unknown or finished id; 409 `{ "ok": false, "error": "not-killable" }` for bg sessions.

The context window size is not sent: the app owns it (1 M default, user setting).

State → group mapping (computed plugin-side, so a new state needs no Rust change):

| Group | States |
|---|---|
| `attention` | `awaiting_permission`, `awaiting_plan`, `awaiting_question`, `awaiting`, `error` (and their `bg_*` variants) |
| `working` | `working`, `subagent`, `compacting`, `throttled`, `bg_working` |
| `idle` | `idle`, `bg_idle` |

`finished` sessions are not listed.

### Card details (app behaviour)

- The inactive section is sorted by `lastActivityAt`, newest first.
- Context ring thresholds: 65 % / 80 % / 90 % of the window (1 M by default).
- Hovering a card expands it in place: memory (loader while `/details` is pending), start date,
  model, branch, and a two-step kill button ("Confirmer ?" for 3 s; Shift+click kills immediately).

### Where the recap comes from

Claude Code persists its idle recap in the session transcript as
`{"type":"system","subtype":"away_summary","content":"…","timestamp":"…"}`, and a short title as
`{"type":"ai-title","aiTitle":"…"}`. Reading them costs no tokens: it is a local file scan.

- **Transcript path:** `<pid>.json` does not carry it. Both hooks (`notification.sh`,
  `notification.ps1`) add a `transcript` field (from the payload's `transcript_path`) to the
  `SessionStart` line. On Windows the plugin maps a WSL path to UNC through `env.ts`.
- **Read lazily:** only while serving `GET /sessions`, never from the 1 s tick.
- **Read from the end:** scan backwards in chunks until the last `away_summary`, the last
  `ai-title` and the last main-thread `assistant` entry (model, `gitBranch`, usage) are found (bounded to a few MB). Transcripts measured 2026-12-04: median 1.2 MB,
  max 53 MB.
- **Cache** per file, keyed on its size; rescan only when it grew.
- Strip the trailing ` (turn off recaps in /config)` from the recap.
- `stale` = recap timestamp earlier than the last `UserPromptSubmit` in the session's NDJSON log.

**Missing transcript path:** a session started before the hook stamped `transcriptPath` is resolved by
`resolveTranscriptPath` (`transcript-recap.ts`): first `<claude home>/projects/<cwd with non-alphanumerics
replaced by "-">/<sessionId>.jsonl`, then a scan of every `projects/*/` dir. Hits are cached for the plugin
lifetime, misses for 60 s.

## App side (Rust, egui/eframe)

Lives in `overview/`. Polls `GET /sessions` every second.

### Layout

| Narrow window | Wide window |
|---|---|
| ![Panel](overview-window/panel-grouped.jpg) | ![Grid](overview-window/grid-grouped.jpg) |

AI-generated mockups: layout and style only — their text is invented, and the empty placeholder
tiles in the grid image are not part of the design (a section shows only its own tiles).

- One window whose layout follows its width: a single column when narrow (side panel), a 2–4
  column grid when wide. No mode switch.
- Three sections, in order: **Attend ta réponse**, **Travaille**, **Inactives** — label + count,
  hidden when empty. Inside a section: slot order, keyless sessions last.

### Card

- Coloured rail (left in a column, top in the grid) in the state's accent colour.
- Slot number square (`—` without a key), state chip with icon + label, plus the tool name when
  working (`En cours · Bash`), a clock with the recap's age (`il y a 4 min`).
- Bold title, then the recap in grey.
- `attention` cards get a soft tinted background.
- Stale recap: faded italic, tagged `récap précédent`. No recap: muted italic
  `pas encore de récap`.
- Click → `POST /focus/<sessionId>`.

### Header and window

- Logo, `Sessions`, session count, an `à jour` indicator, a theme toggle (sun/moon) and a pin
  (always on top).
- Light theme by default; dark on toggle. The app does not follow the system theme.
- Pin off by default.
- Position, size, pin and theme persist across launches. No edge docking.
- Plugin unreachable (e.g. during `pnpm sd:reload`): a `Plugin injoignable — nouvelle
  tentative…` banner, the last list greyed out, automatic retry.
- Fonts embedded in the binary: Inter for text, Phosphor for state icons.

### Build

- `pnpm build:overview` builds for the host the Stream Deck app runs on:
  - from WSL: copies `overview/` to a Windows-side build dir and runs the Windows `cargo.exe`
    there (WSL has no mingw and an old distro `rustc`; Windows has a current rustup toolchain,
    and cargo build scripts are unreliable over `\\wsl.localhost` UNC paths);
  - on macOS: native `cargo build --release`.
- The binary (`claude-overview.exe` / `claude-overview`) is copied into
  `com.julien.claudesessions.sdPlugin/bin/`; it is not committed.

## Out of scope

Current tool target (file/command), todo text, last prompt, assistant reply excerpt, push
updates (SSE), killing a session from the window, edge docking, following the system theme.

## Edge panel mode (added 2026-12-04, Windows first)

Supersedes "No edge docking" above. Two modes, switched from a header button and persisted:
**window** (everything above) and **edge panel**.

- **Edge panel:** a borderless, always-on-top, single-column panel, full work-area height of the
  leftmost monitor, docked to its left edge. It slides in (~150 ms) when the cursor stays against
  that edge for ~300 ms, and slides out ~500 ms after the cursor leaves it. The pin keeps it open.
  Edges between two monitors never trigger it.
- **Always running:** the plugin starts the app at plugin startup with `--background` (no visible
  window in either mode). Closing the window/panel hides it; the app keeps running.
- **Performance budget:** while hidden, no repaint and no HTTP polling. Only a cursor probe runs
  (`GetCursorPos` every ~50 ms, edge-panel mode only). Polling resumes, with an immediate fetch,
  as soon as the panel or window is shown.
- **Single instance + commands:** the app listens on `127.0.0.1:53978`. A Stream Deck press
  connects and sends `show\n`; connection refused → the plugin spawns the app with `--show`.
  In window mode `show` reveals and raises the window (the plugin then runs its Win32 raise on the
  `claude-overview` process for the foreground lock); in edge-panel mode it slides the panel in until the cursor leaves it.
- **Switching by dragging:** releasing a dragged window with its left edge within ~12 physical px of
  the leftmost monitor's edge docks it (panel open, then the normal auto-hide); an orange strip
  previews it while dragging. In edge mode the header is a drag handle: a drop more than ~40 logical
  px from the edge undocks to window mode at the drop position with the previous window size. The
  cursor thread watches the left button only while the window is visible (window mode) or docked.
- **macOS:** window mode only for now.

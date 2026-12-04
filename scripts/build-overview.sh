#!/usr/bin/env bash
# Build the overview window binary and copy it into the plugin bin/ dir.
# WSL: build with the Windows cargo.exe on a Windows-side copy (UNC build is unreliable).
# macOS: native cargo build.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN_DIR="$ROOT/com.julien.claudesessions.sdPlugin/bin"
mkdir -p "$BIN_DIR"

case "$(uname -s)" in
  Darwin*)
    cargo build --release --manifest-path "$ROOT/overview/Cargo.toml"
    SRC="$ROOT/overview/target/release/claude-overview"
    ;;
  Linux*)
    if [ ! -d /mnt/c ]; then
      echo "error: build:overview supports WSL (Windows host) and macOS only" >&2
      exit 1
    fi
    if [ -z "${WIN_USER:-}" ]; then
      WIN_USER="$(cmd.exe /c 'echo %USERNAME%' 2>/dev/null | tr -d '\r')"
    fi
    WIN_HOME="/mnt/c/Users/${WIN_USER}"
    if [ ! -d "$WIN_HOME" ]; then
      echo "error: Windows user dir not found at $WIN_HOME (set WIN_USER=<name>)" >&2
      exit 1
    fi
    BUILD_DIR="$WIN_HOME/AppData/Local/Temp/streamdeck-claude-overview"
    WIN_BUILD_DIR="C:\\Users\\${WIN_USER}\\AppData\\Local\\Temp\\streamdeck-claude-overview"
    mkdir -p "$BUILD_DIR"
    rsync -a --delete --exclude target/ "$ROOT/overview/" "$BUILD_DIR/"
    cmd.exe /c "cd /d ${WIN_BUILD_DIR} && cargo build --release"
    # A running resident instance locks the exe; pnpm sd:reload respawns it afterwards.
    taskkill.exe /IM claude-overview.exe /F >/dev/null 2>&1 || true
    # Bring the lockfile back so dependency versions are pinned in the repo.
    command cp -f "$BUILD_DIR/Cargo.lock" "$ROOT/overview/Cargo.lock"
    SRC="$BUILD_DIR/target/release/claude-overview.exe"
    ;;
  *)
    echo "error: unsupported platform $(uname -s)" >&2
    exit 1
    ;;
esac

if [ ! -f "$SRC" ]; then
  echo "error: build did not produce $SRC" >&2
  exit 1
fi
command cp -f "$SRC" "$BIN_DIR/"
echo "copied $(basename "$SRC") -> $BIN_DIR/"

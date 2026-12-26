import { test } from "node:test";
import assert from "node:assert/strict";
import { pickAlacrittyWindow } from "./alacritty-window-match.js";

const win = (title: string) => ({ title });

test("exact session-name match wins, case-insensitively", () => {
  const best = pickAlacrittyWindow("Transparent folder icon backgrounds", [
    win("Other task"),
    win("transparent FOLDER icon backgrounds"),
  ]);
  assert.equal(best?.title, "transparent FOLDER icon backgrounds");
});

test("falls back to a title containing the label", () => {
  const best = pickAlacrittyWindow("streamdeck", [win("~/projects"), win("claude — streamdeck (zsh)")]);
  assert.equal(best?.title, "claude — streamdeck (zsh)");
});

test("exact match beats a containing match listed earlier", () => {
  const best = pickAlacrittyWindow("api", [win("fix api layer"), win("api")]);
  assert.equal(best?.title, "api");
});

test("untitled windows never match", () => {
  assert.equal(pickAlacrittyWindow("foo", [win(""), win("   ")]), null);
});

test("no match and empty label return null", () => {
  assert.equal(pickAlacrittyWindow("foo", [win("bar")]), null);
  assert.equal(pickAlacrittyWindow("  ", [win("bar")]), null);
});

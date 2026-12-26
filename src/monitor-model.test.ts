import { test } from "node:test";
import assert from "node:assert/strict";
import { moveSelection, selectedIndex, truncate, visibleWindow } from "./monitor-model.js";
import { renderMonitorSvg } from "./monitor-render.js";
import type { DisplayEntry } from "./state-tracker.js";

// Only the fields the monitor reads; cast keeps the tests free of SDK/session setup.
const entry = (id: string, label = id, state: DisplayEntry["state"] = "idle"): DisplayEntry =>
  ({
    session: { sessionId: id, label, cwd: `/p/${id}`, pid: 1, origin: "wsl", terminal: "unknown" },
    state,
  }) as unknown as DisplayEntry;

const list = (n: number) => Array.from({ length: n }, (_, i) => entry(`s${i}`));

test("selection defaults to the first row when nothing is selected", () => {
  assert.equal(selectedIndex(list(3), undefined), 0);
  assert.equal(selectedIndex(list(3), "gone"), 0);
  assert.equal(selectedIndex(list(3), "s2"), 2);
});

test("rotation moves the selection by ticks and clamps at both ends", () => {
  const es = list(4);
  assert.equal(moveSelection(es, "s0", 1), "s1");
  assert.equal(moveSelection(es, "s1", -1), "s0");
  assert.equal(moveSelection(es, "s0", -5), "s0", "no wrap below the first session");
  assert.equal(moveSelection(es, "s2", 9), "s3", "no wrap past the last session");
});

test("rotation from no selection starts at the first row", () => {
  assert.equal(moveSelection(list(3), undefined, 1), "s1");
});

test("no sessions means no selection", () => {
  assert.equal(moveSelection([], undefined, 1), undefined);
});

test("window shows everything when the list fits", () => {
  assert.deepEqual(visibleWindow(list(3), "s2"), { start: 0, end: 3 });
  assert.deepEqual(visibleWindow([], undefined), { start: 0, end: 0 });
});

test("window keeps the selection centred and never runs off either end", () => {
  const es = list(7);
  assert.deepEqual(visibleWindow(es, "s0"), { start: 0, end: 3 });
  assert.deepEqual(visibleWindow(es, "s3"), { start: 2, end: 5 });
  assert.deepEqual(visibleWindow(es, "s6"), { start: 4, end: 7 });
});

test("truncate keeps short labels and cuts long ones with an ellipsis", () => {
  assert.equal(truncate("short", 10), "short");
  assert.equal(truncate("abcdefghij", 5), "abcd…");
  assert.equal(truncate("ééééé", 3), "éé…", "counts code points, not bytes");
});

test("renderer emits an SVG with every visible label and the empty message", () => {
  const svg = renderMonitorSvg({ entries: list(2).map((e, i) => entry(e.session.sessionId, `proj${i}`, "awaiting_permission")), selectedId: "s1" });
  assert.match(svg, /^<svg /);
  assert.match(svg, />proj0</);
  assert.match(svg, />proj1</);
  assert.match(svg, /permission/);
  assert.doesNotMatch(svg, /No active sessions/, "placeholder only when empty");
  assert.match(renderMonitorSvg({ entries: [] }), /No active sessions/);
});

test("renderer leaves the background transparent", () => {
  const svg = renderMonitorSvg({ entries: list(1) });
  assert.doesNotMatch(svg, /<rect width="200" height="100"/, "no full-size background rect");
});

test("renderer escapes labels so they cannot break the SVG", () => {
  const svg = renderMonitorSvg({ entries: [entry("x", "<b>&\"")] });
  assert.match(svg, /&lt;b&gt;&amp;&quot;/);
  assert.doesNotMatch(svg, /<b>/);
});

import { test } from "node:test";
import assert from "node:assert/strict";

process.env.WSL_DISTRO_NAME ??= "test-distro";
const { sumDescendants, parseStatPpid, parseVmRssBytes } = await import("./process-tree.js");

test("sums the root and all nested descendants, ignoring unrelated processes", () => {
  const rows = [
    { pid: 1, ppid: 0, bytes: 1000 },
    { pid: 10, ppid: 1, bytes: 10 },
    { pid: 11, ppid: 10, bytes: 1 },
    { pid: 12, ppid: 1, bytes: 100 },
    { pid: 20, ppid: 2, bytes: 5000 },
  ];
  assert.deepEqual(sumDescendants(rows, 10), { memoryBytes: 11, processCount: 2 });
  assert.deepEqual(sumDescendants(rows, 1), { memoryBytes: 1111, processCount: 4 });
  assert.deepEqual(sumDescendants(rows, 99), { memoryBytes: null, processCount: null });
});

test("survives a ppid cycle", () => {
  const rows = [{ pid: 1, ppid: 2, bytes: 1 }, { pid: 2, ppid: 1, bytes: 2 }];
  assert.deepEqual(sumDescendants(rows, 1), { memoryBytes: 3, processCount: 2 });
});

test("parses ppid after the last paren and VmRSS in bytes", () => {
  assert.equal(parseStatPpid("42 (we ird) name) S 7 42 42 0"), 7);
  assert.equal(parseVmRssBytes("Name:\tx\nVmRSS:\t   2048 kB\n"), 2048 * 1024);
  assert.equal(parseVmRssBytes("Name:\tkthreadd\n"), 0);
});

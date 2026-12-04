import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import type { Probe, ProbeResult } from "./live-pids.js";
import type { SessionInfo } from "./sessions.js";

// env.ts throws on unreplaced build sentinels (tsx skips rollup's transform), so
// give it a distro before the subjects load — needed on macOS / non-WSL Linux.
process.env.WSL_DISTRO_NAME ??= "test-distro";
const { createLivenessChecker, killProbe } = await import("./live-pids.js");
const { pruneDeadSessions } = await import("./sessions.js");

function session(pid: number, origin: "wsl" | "windows" = "wsl"): SessionInfo {
  return { sessionId: `sid-${origin}-${pid}`, pid, origin, kind: "interactive", startedAt: 0 } as unknown as SessionInfo;
}

function table(map: Record<number, ProbeResult>): Probe {
  return async (pid) => map[pid] ?? "dead";
}

function checker(over: { wsl?: Probe; canary?: () => Promise<boolean>; win?: Probe; now?: () => number }) {
  return createLivenessChecker({
    wslProbe: over.wsl ?? table({}),
    windowsProbe: over.win ?? table({}),
    wslCanary: over.canary,
    canCheckWindows: true,
    now: over.now,
  });
}

function fakeKill(code: string | null) {
  const original = process.kill;
  process.kill = ((): true => {
    if (code) throw Object.assign(new Error(code), { code });
    return true;
  }) as typeof process.kill;
  return () => { process.kill = original; };
}

test("killProbe: EPERM is alive, ESRCH is dead, any other errno is an error rather than dead", async () => {
  for (const [code, expected] of [["EPERM", "alive"], ["ESRCH", "dead"], ["EINVAL", "error"]] as const) {
    const restore = fakeKill(code);
    try {
      assert.equal(await killProbe(123), expected, code);
    } finally {
      restore();
    }
  }
});

test("killProbe: the current process is alive and a reaped child is dead (real process.kill)", async () => {
  assert.equal(await killProbe(process.pid), "alive");
  const child = spawn(process.execPath, ["-e", ""]);
  await once(child, "close");
  assert.equal(await killProbe(child.pid!), "dead");
});

test("a dead PID with a healthy WSL canary is reported dead and not as a failure", async () => {
  const check = checker({ wsl: table({ 10: "alive" }), canary: async () => true });
  const sessions = [session(10), session(11)];
  const res = await check(sessions);
  assert.deepEqual([...res.live], [sessions[0]]);
  assert.equal(res.error, undefined);
  assert.equal(res.failedOrigins.size, 0);
});

test("WSL canary failure replays the last good answer within 10 s, then reports an error, never a confident dead", async () => {
  let t = 1_000_000;
  let healthy = true;
  const check = checker({
    wsl: async () => (healthy ? "alive" : "dead"),
    canary: async () => healthy,
    now: () => t,
  });
  const sessions = [session(10)];
  assert.equal((await check(sessions)).live.size, 1);

  healthy = false;
  t += 5_000;
  const cached = await check(sessions);
  assert.equal(cached.live.size, 1);
  assert.equal(cached.fromCache, true);
  assert.match(cached.error ?? "", /wsl/);
  assert.ok(cached.failedOrigins.has("wsl"));

  t += 6_000;
  const expired = await check(sessions);
  assert.equal(expired.live.size, 0);
  assert.ok(expired.error);
  assert.ok(expired.failedOrigins.has("wsl"));
});

test("an unexpected probe error is a failure for its origin, not a dead process", async () => {
  const check = checker({ win: table({ 20: "error" }) });
  const res = await check([session(20, "windows")]);
  assert.ok(res.failedOrigins.has("windows"));
  assert.ok(res.error);
});

test("pruneDeadSessions leaves files of a skipped origin alone and deletes them otherwise", async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), "prune-"));
  const sources = [{ origin: "wsl" as const, path: tmpDir }];
  const file = join(tmpDir, "999999991.json");
  const s = { ...session(999999991), sessionId: "prune-test-sid" };
  try {
    await writeFile(file, "{}");
    const old = new Date(Date.now() - 3_600_000);
    await utimes(file, old, old);
    await pruneDeadSessions([s], new Set<SessionInfo>(), Date.now(), new Set(["wsl"]), sources);
    await stat(file);
    await pruneDeadSessions([s], new Set<SessionInfo>(), Date.now(), new Set(), sources);
    await assert.rejects(stat(file), { code: "ENOENT" });
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("two files sharing a sessionId: liveness is per file, dead json pruned, shared events log kept", async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), "prune-dup-"));
  const sources = [{ origin: "wsl" as const, path: tmpDir }];
  const dead = { ...session(100), sessionId: "shared-sid" };
  const alive = { ...session(200), sessionId: "shared-sid" };
  const events = join(tmpDir, "shared-sid.events.ndjson");
  try {
    const res = await checker({ wsl: table({ 200: "alive" }), canary: async () => true })([dead, alive]);
    assert.deepEqual([...res.live], [alive]);

    const old = new Date(Date.now() - 3_600_000);
    for (const f of ["100.json", "200.json", "shared-sid.events.ndjson"]) {
      await writeFile(join(tmpDir, f), "{}");
      await utimes(join(tmpDir, f), old, old);
    }
    assert.equal(await pruneDeadSessions([dead, alive], res.live, Date.now(), new Set(), sources), 1);
    await assert.rejects(stat(join(tmpDir, "100.json")), { code: "ENOENT" });
    await stat(join(tmpDir, "200.json"));
    await stat(events);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

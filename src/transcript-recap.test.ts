import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { cacheSizes, clearResolverCache, pruneRecapCaches, encodeProjectDir, readRecap, resolveTranscriptPath } from "./transcript-recap.js";

const dir = await mkdtemp(join(tmpdir(), "recap-test-"));
const line = (o: unknown) => JSON.stringify(o);
const filler = (n: number) => Array.from({ length: n }, (_, i) => line({ type: "user", i, text: "x".repeat(200) }));

test("finds the last recap and title, strips the suffix, parses the timestamp", async () => {
  const p = join(dir, "a.jsonl");
  await writeFile(p, [
    line({ type: "ai-title", aiTitle: "Old title" }),
    line({ type: "system", subtype: "away_summary", content: "old recap", timestamp: "2026-12-04T10:00:00.000Z" }),
    ...filler(20),
    line({ type: "ai-title", aiTitle: "New title" }),
    line({ type: "system", subtype: "away_summary", content: "New recap (turn off recaps in /config)", timestamp: "2026-12-04T11:00:00.000Z" }),
    "",
  ].join("\n"));
  assert.deepEqual(await readRecap(p), {
    title: "New title",
    recap: "New recap",
    recapAt: Date.parse("2026-12-04T11:00:00.000Z"),
  });
});

test("finds a line that straddles chunk boundaries, with multi-byte content", async () => {
  const p = join(dir, "b.jsonl");
  const recap = line({ type: "system", subtype: "away_summary", content: "récap é".repeat(40), timestamp: "2026-12-04T11:00:00.000Z" });
  await writeFile(p, [recap, ...filler(60)].join("\n") + "\n");
  for (const chunkBytes of [64, 100, 1000, 4097]) {
    const r = await readRecap(p, { chunkBytes });
    assert.equal(r.recap, "récap é".repeat(40));
    // The cache keys on size only: write a copy so each chunk size really rescans.
    await writeFile(p, [recap, ...filler(60), ""].join("\n") + " ".repeat(chunkBytes % 7));
  }
});

test("returns {} for a missing file, and a partial result when only one entry exists", async () => {
  assert.deepEqual(await readRecap(join(dir, "nope.jsonl")), {});
  const p = join(dir, "c.jsonl");
  await writeFile(p, line({ type: "ai-title", aiTitle: "Only title" }) + "\n");
  assert.deepEqual(await readRecap(p), { title: "Only title" });
});

test("rescans when the file grows", async () => {
  const p = join(dir, "d.jsonl");
  await writeFile(p, line({ type: "ai-title", aiTitle: "T" }) + "\n");
  assert.deepEqual(await readRecap(p), { title: "T" });
  await writeFile(p, line({ type: "ai-title", aiTitle: "T" }) + "\n" + line({ type: "system", subtype: "away_summary", content: "R", timestamp: "2026-12-04T11:00:00.000Z" }) + "\n");
  assert.equal((await readRecap(p)).recap, "R");
});

test("reads model, branch and context tokens from the last main-thread assistant entry", async () => {
  const p = join(dir, "usage.jsonl");
  const asst = (model: string, usage: unknown, extra: object = {}) =>
    line({ type: "assistant", gitBranch: "feat/x", message: { model, usage }, ...extra });
  await writeFile(p, [
    asst("old-model", { input_tokens: 1, cache_read_input_tokens: 1 }),
    asst("main-model", { input_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 }),
    asst("side-model", { input_tokens: 999 }, { isSidechain: true }),
    "",
  ].join("\n"));
  const r = await readRecap(p);
  assert.equal(r.model, "main-model");
  assert.equal(r.branch, "feat/x");
  assert.equal(r.contextTokens, 125);
});

test("encodeProjectDir replaces every non-alphanumeric char", () => {
  assert.equal(encodeProjectDir("/home/julien/dev/foo"), "-home-julien-dev-foo");
  assert.equal(encodeProjectDir("C:\\Tools\\x"), "C--Tools-x");
});

test("resolveTranscriptPath: stamped path, encoded guess, scan, negative cache", async () => {
  clearResolverCache();
  const home = join(dir, "claude-home");
  const projects = join(home, "projects");
  await mkdir(join(projects, "-work-app"), { recursive: true });
  await mkdir(join(projects, "other-encoding"), { recursive: true });
  await writeFile(join(projects, "-work-app", "s1.jsonl"), "");
  await writeFile(join(projects, "other-encoding", "s2.jsonl"), "");

  assert.equal(await resolveTranscriptPath({ sessionId: "s1", cwd: "/x", transcriptPath: "/given" }, home), "/given");
  assert.equal(await resolveTranscriptPath({ sessionId: "s1", cwd: "/work/app" }, home), join(projects, "-work-app", "s1.jsonl"));
  assert.equal(await resolveTranscriptPath({ sessionId: "s2", cwd: "/work/app" }, home), join(projects, "other-encoding", "s2.jsonl"));

  assert.equal(await resolveTranscriptPath({ sessionId: "s3", cwd: "/work/app" }, home, 1000), undefined);
  await writeFile(join(projects, "-work-app", "s3.jsonl"), "");
  assert.equal(await resolveTranscriptPath({ sessionId: "s3", cwd: "/work/app" }, home, 2000), undefined);
  assert.equal(await resolveTranscriptPath({ sessionId: "s3", cwd: "/work/app" }, home, 62_000), join(projects, "-work-app", "s3.jsonl"));
});

test("incremental scan: appended bytes are merged over cached fields; shrink rescans fully", async () => {
  const p = join(dir, "inc.jsonl");
  const asst = (model: string) => line({ type: "assistant", gitBranch: "main", message: { model, usage: { input_tokens: 5 } } });
  await writeFile(p, line({ type: "ai-title", aiTitle: "Old" }) + "\n" + asst("m1") + "\n");
  assert.deepEqual(await readRecap(p), { title: "Old", model: "m1", branch: "main", contextTokens: 5 });
  const base = line({ type: "ai-title", aiTitle: "Old" }) + "\n" + asst("m1") + "\n";
  const recap = line({ type: "system", subtype: "away_summary", content: "R", timestamp: "2026-12-04T11:00:00.000Z" });
  await writeFile(p, base + recap + "\n" + asst("m2") + "\n");
  const r = await readRecap(p);
  assert.equal(r.title, "Old");
  assert.equal(r.recap, "R");
  assert.equal(r.model, "m2");
  await writeFile(p, line({ type: "ai-title", aiTitle: "New" }) + "\n");
  assert.deepEqual(await readRecap(p), { title: "New" });
});

test("incremental scan handles a partial line at the old end", async () => {
  const p = join(dir, "partial.jsonl");
  const full = line({ type: "system", subtype: "away_summary", content: "Whole", timestamp: "2026-12-04T11:00:00.000Z" });
  await writeFile(p, line({ type: "ai-title", aiTitle: "T" }) + "\n" + full.slice(0, 20));
  await readRecap(p);
  await writeFile(p, line({ type: "ai-title", aiTitle: "T" }) + "\n" + full + "\n");
  assert.equal((await readRecap(p)).recap, "Whole");
});

test("pruneRecapCaches drops entries outside the live sets", async () => {
  const p = join(dir, "prune.jsonl");
  await writeFile(p, line({ type: "ai-title", aiTitle: "T" }) + "\n");
  await readRecap(p);
  pruneRecapCaches(new Set(), new Set());
  assert.equal(cacheSizes().recaps, 0);
});

import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluate, scheduledMs, sha256 } from "../rules/linkedin-scheduled-first-comment-48h/handler";

const HANDLER = join(import.meta.dir, "..", "rules", "linkedin-scheduled-first-comment-48h", "handler.ts");
const NOW = "2026-12-28T20:00:00Z";
const SCHED = "2027-01-05T16:00:00Z"; // > 48h after every timestamp below
const TEXT = "The full argument is on Substack: https://thewhyman.substack.com/p/build-the-harness";
const good = (over: any = {}) => ({
  scheduled_at: SCHED, status: "scheduled", type: "linkedin_post",
  first_comment: { text: TEXT, saved_at: "2026-12-28T18:00:00Z", jury: { verdict: "PASS", text_sha256: sha256(TEXT), families: ["gemini", "openai"], at: "2026-12-28T18:30:00Z" }, ...over },
});
const run = (posts: any[], extra: any = {}) => evaluate({ posts: { posts }, now: NOW, ...extra });
const codes = (r: any) => r.findings.map((f: any) => f.code);

describe("linkedin-scheduled-first-comment-48h", () => {
  test("PASS: saved, jury-passed, essay-linking, >=48h ahead", () => { expect(run([good()]).verdict).toBe("PASS"); });
  test("BLOCK: first_comment missing (the 2026-12-28 incident)", () => {
    const r = run([{ scheduled_at: SCHED, status: "scheduled" }]); expect(r.verdict).toBe("BLOCK"); expect(codes(r)).toContain("first-comment-missing");
  });
  test("BLOCK: empty text, and text with no essay link", () => {
    expect(codes(run([good({ text: "  " })]))).toContain("first-comment-empty");
    expect(codes(run([good({ text: "Read more on my blog" })]))).toContain("first-comment-no-essay-link");
  });
  test("BLOCK: bare string is unjuried", () => {
    expect(codes(run([{ scheduled_at: SCHED, status: "scheduled", first_comment: TEXT }]))).toContain("first-comment-unjuried");
  });
  test("BLOCK: saved inside the 48h window, and exactly at the boundary passes", () => {
    expect(codes(run([good({ saved_at: "2027-01-04T00:00:00Z" })]))).toContain("saved-too-late");
    expect(run([good({ saved_at: "2027-01-03T16:00:00Z", jury: { verdict: "PASS", text_sha256: sha256(TEXT), families: ["a", "b"], at: "2027-01-03T16:00:00Z" } })]).verdict).toBe("PASS");
  });
  test("BLOCK: jury FAIL, single family, late, or absent", () => {
    const j = (o: any) => good({ jury: { verdict: "PASS", text_sha256: sha256(TEXT), families: ["a", "b"], at: "2026-12-28T18:30:00Z", ...o } });
    expect(codes(run([j({ verdict: "FAIL" })]))).toContain("jury-not-pass");
    expect(codes(run([j({ families: ["a", "a"] })]))).toContain("jury-single-family");
    expect(codes(run([j({ at: "2027-01-05T00:00:00Z" })]))).toContain("jury-too-late");
    expect(codes(run([good({ jury: undefined })]))).toContain("jury-missing");
  });
  test("BLOCK: text edited after the jury (hash tied to exact text)", () => {
    const g = good(); g.first_comment.text = TEXT + " edited"; expect(codes(run([g]))).toContain("jury-text-mismatch");
  });
  test("fail closed: unparseable schedule", () => {
    expect(codes(run([{ date: "soon", status: "scheduled" }]))).toContain("schedule-unparseable");
  });
  test("date + 'HH:MM tz' form resolves PST (UTC-8) and PDT (UTC-7)", () => {
    expect(new Date(scheduledMs({ date: "2026-12-28", time: "08:00 America/Los_Angeles" })!).toISOString()).toBe("2026-12-28T16:00:00.000Z");
    expect(new Date(scheduledMs({ date: "2026-07-01", time: "08:00 America/Los_Angeles" })!).toISOString()).toBe("2026-07-01T15:00:00.000Z");
  });
  test("scope: published, group and comment items are not checked", () => {
    const r = run([{ scheduled_at: SCHED, status: "published" }, { scheduled_at: SCHED, status: "scheduled", type: "linkedin_group" }, { scheduled_at: SCHED, status: "scheduled", type: "linkedin_comment" }]);
    expect(r.verdict).toBe("PASS"); expect(r.checked).toBe(0);
  });
  test("claim: 'first comment will go up' with a bad post => claim-false", () => {
    const r = run([{ scheduled_at: SCHED, status: "scheduled" }], { claimsText: "Tomorrow's post is set. The first comment will go up at 8:05." });
    expect(codes(r)).toContain("claim-false");
  });
  test("claim: no posts file at all => BLOCK with claim-without-evidence", () => {
    const r = evaluate({ claimsText: "first comment will go up after publish", targetMissing: true, now: NOW });
    expect(r.verdict).toBe("BLOCK"); expect(codes(r)).toEqual(expect.arrayContaining(["posts-file-missing", "claim-without-evidence"]));
  });
  test("claim wording does not trigger on unrelated text, and a good post makes the claim legitimate", () => {
    expect(codes(run([good()], { claimsText: "The first comment will go up; it is saved and jury-passed." }))).toEqual([]);
    expect(run([good()], { claimsText: "Posted on time." }).verdict).toBe("PASS");
  });
});

describe("CLI exit codes", () => {
  const cli = (args: any) => Bun.spawnSync(["bun", "run", HANDLER, JSON.stringify(args)], { env: { ...process.env, CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "fc-")) } });
  test("missing target exits 1, good file exits 0, bad file exits 1", () => {
    expect(cli({ target: "/nonexistent.json" }).exitCode).toBe(1);
    const d = mkdtempSync(join(tmpdir(), "fc-")); const f = join(d, "p.json");
    writeFileSync(f, JSON.stringify({ posts: [good()] })); expect(cli({ target: f, now: NOW }).exitCode).toBe(0);
    writeFileSync(f, JSON.stringify({ posts: [{ scheduled_at: SCHED, status: "scheduled" }] })); expect(cli({ target: f, now: NOW }).exitCode).toBe(1);
  });
});

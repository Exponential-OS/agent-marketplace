// Playbook rule evidence for gates that pre-date lib/gate-kit.ts.
// linkedin-scheduled-first-comment-48h: R3.3, R6.1, R6.2.  reddit-prepost-viability: R2.3.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { evaluate } from "../../rules/linkedin-scheduled-first-comment-48h/handler";

const NOW = "2026-12-28T20:00:00Z";
const SCHED = "2027-01-05T16:00:00Z";
const run = (posts: any[], extra: any = {}) => evaluate({ posts: { posts }, now: NOW, ...extra });
const codes = (r: any) => r.findings.map((f: any) => f.code);

describe("linkedin-scheduled-first-comment-48h (playbook R3.3, R6.1, R6.2)", () => {
  test("R6.1 BLOCK: no saved first comment 48h ahead", () => {
    expect(codes(run([{ scheduled_at: SCHED, status: "scheduled" }]))).toContain("first-comment-missing");
  });
  test("R3.3 BLOCK: first comment does not link the essay", () => {
    const fc = { text: "no link here", saved_at: "2026-12-28T18:00:00Z" };
    expect(codes(run([{ scheduled_at: SCHED, status: "scheduled", first_comment: fc }]))).toContain("first-comment-no-essay-link");
  });
  test("R6.2 BLOCK: a brief claims a first comment will go up without evidence", () => {
    expect(codes(run([{ scheduled_at: SCHED, status: "scheduled" }], { claimsText: "The first comment will go up at 8:05." }))).toContain("claim-false");
  });
});

describe("reddit-prepost-viability (playbook R2.3)", () => {
  test("R2.3 BLOCK: a subreddit with a prior removal in the seed ledger is refused (exit 1)", () => {
    const dir = join(import.meta.dir, "..", "..", "rules", "reddit-prepost-viability");
    const r = Bun.spawnSync(["python3", join(dir, "check.py"), JSON.stringify({ subreddit: "r/LocalLLaMA", body: "How do you measure retrieval quality? In my testing, we measured 50 samples.", ledger_path: join(dir, "reddit-surface-history.seed.json"), handle: "your-reddit-handle" })]);
    expect(r.exitCode).toBe(1);
    expect(JSON.parse(r.stdout.toString().trim().split("\n")[0]).verdict).toBe("BLOCK");
  });
});

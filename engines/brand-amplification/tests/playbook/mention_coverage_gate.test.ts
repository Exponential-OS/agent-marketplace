import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluate } from "../../rules/mention-coverage-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const home = mkdtempSync(join(tmpdir(), "mention-"));
mkdirSync(join(home, "network", "people"), { recursive: true });
const put = (slug: string, o: any) => writeFileSync(join(home, "network", "people", `${slug}.json`), JSON.stringify(o));
put("jane-doe", { linkedin: "https://www.linkedin.com/in/janedoe", rejected_handles: ["https://www.linkedin.com/in/jane-doe-stranger"] });
const jane = { name: "Jane Doe", slug: "jane-doe" };
const good = { name: "Jane Doe", slug: "jane-doe", entity_resolved: true, handle: "https://www.linkedin.com/in/janedoe" };
const base = { surface: "linkedin", text: "Thanks to Jane Doe", named_people: [jane], mentions: [good], career_home: home };

describe("mention-coverage-gate", () => {
  test("PASS: resolved, verified mention (pre and post with live check)", () => {
    expectPass(evaluate(base));
    expectPass(evaluate({ ...base, live_mentions_verified: true, verified_at: "2026-12-28T20:00:00Z" }, { phase: "post" }));
  });
  test("R5.2 BLOCK: missing, unresolved, plain @text, mismatch, rejected, no file", () => {
    expectBlock(evaluate({ ...base, mentions: [] }), "R5.2", "mention-missing");
    expectBlock(evaluate({ ...base, mentions: [{ ...good, entity_resolved: false }] }), "R5.2", "mention-not-resolved");
    expectBlock(evaluate({ ...base, text: "cc @JaneDoe" }), "R5.2", "plain-at-text");
    expectBlock(evaluate({ ...base, mentions: [{ ...good, handle: "https://www.linkedin.com/in/someone-else" }] }), "R5.2", "handle-mismatch");
    expectBlock(evaluate({ ...base, mentions: [{ ...good, handle: "https://www.linkedin.com/in/jane-doe-stranger" }] }), "R5.2", "rejected-handle");
    expectBlock(evaluate({ ...base, named_people: [{ name: "No One", slug: "no-one" }], mentions: [{ name: "No One", slug: "no-one", entity_resolved: true, handle: "x" }] }), "R5.2", "person-file-missing");
  });
  test("R5.3 BLOCK: person in LigoSocial create payload; unverified live mentions in post", () => {
    expectBlock(evaluate({ ...base, tool: "ligosocial" }), "R5.3", "person-in-ligosocial-create");
    expectBlock(evaluate(base, { phase: "post" }), "R5.3", "live-mentions-unverified");
    expectBlock(evaluate({ ...base, live_mentions_verified: true }, { phase: "post" }), "R5.3", "verified-at-missing");
    expectPass(evaluate({ ...base, tool: "ligosocial", mentions: [{ ...good, type: "company" }] }));
  });
  test("fail closed: missing career_home, missing arrays, bad input", () => {
    expectBlock(evaluate({ ...base, career_home: undefined }), "R5.2", "career-home-missing");
    expectBlock(evaluate({ surface: "linkedin", text: "x" }), "R5.2", "input-invalid");
    expect(evaluate(null as any).verdict).toBe("BLOCK");
  });
});

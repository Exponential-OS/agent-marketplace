// playbook-coverage-check: R14.6 (rule without skill or gate fails), R14.9 (untagged or unmatrixed rule fails).
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCoverage, parseMatrix, MATRIX_BEGIN, MATRIX_END } from "../../lib/playbook-coverage";
import { resolvePlaybook } from "../../scripts/check-playbook-coverage";
import { evaluate } from "../../rules/playbook-coverage-check/handler";
import { expectBlock, expectPass } from "./_helpers";
import { existsSync, readFileSync } from "node:fs";

const FM = "---\nname: x\n---\n";
const pb = (body: string, rows: string[]) => `${FM}\n## 1. Source\n\n${body}\n\n## 16. Skill and gate coverage\n\n${MATRIX_BEGIN}\n| Rule | Owning skill(s) | Gate | Runs | Status |\n|---|---|---|---|---|\n${rows.join("\n")}\n${MATRIX_END}\n`;

function repo(opts: { skillCites?: boolean; gate?: boolean; manifest?: boolean; test?: boolean } = {}) {
  const o = { skillCites: true, gate: true, manifest: true, test: true, ...opts };
  const d = mkdtempSync(join(tmpdir(), "cov-"));
  mkdirSync(join(d, "skills", "s1"), { recursive: true }); writeFileSync(join(d, "skills", "s1", "SKILL.md"), o.skillCites ? "cites R1.1" : "nothing");
  mkdirSync(join(d, "rules", "g1"), { recursive: true }); mkdirSync(join(d, "tests"), { recursive: true });
  if (o.gate) writeFileSync(join(d, "rules", "g1", "handler.ts"), "");
  if (o.manifest) writeFileSync(join(d, "rules", "g1", "manifest.json"), JSON.stringify({ playbook_rules: ["R1.1"] }));
  if (o.test) writeFileSync(join(d, "tests", "g1.test.ts"), "// R1.1 g1");
  return d;
}
const GOOD_BODY = "- **[R1.1]** a rule";
const GOOD_ROW = ["| R1.1 | s1 | g1 | pre: x | GATE |"];
const errs = (b: string, rows: string[], r: string) => checkCoverage(pb(b, rows), r).errors.map((e) => e.code);

describe("coverage checker", () => {
  test("PASS on a fully covered rule", () => { expect(errs(GOOD_BODY, GOOD_ROW, repo())).toEqual([]); });
  test("R14.9 FAIL: rule without a matrix row, and untagged bullet", () => {
    expect(errs(GOOD_BODY, [], repo())).toContain("missing-matrix-row");
    expect(errs(GOOD_BODY + "\n- a new rule with no id", GOOD_ROW, repo())).toContain("untagged-rule");
  });
  test("R14.6 FAIL: no owning skill, skill not citing the id, skill missing", () => {
    expect(errs(GOOD_BODY, ["| R1.1 |  | g1 | x | GATE |"], repo())).toContain("no-owning-skill");
    expect(errs(GOOD_BODY, GOOD_ROW, repo({ skillCites: false }))).toContain("skill-not-citing-rule");
    expect(errs(GOOD_BODY, ["| R1.1 | ghost | g1 | x | GATE |"], repo())).toContain("skill-not-found");
  });
  test("R14.6 FAIL: no gate, gate dir missing, manifest lacks id, no test", () => {
    expect(errs(GOOD_BODY, ["| R1.1 | s1 | none | none | GATE |"], repo())).toContain("no-gate");
    expect(errs(GOOD_BODY, GOOD_ROW, repo({ gate: false }))).toContain("gate-not-found");
    expect(errs(GOOD_BODY, GOOD_ROW, repo({ manifest: false }))).toContain("gate-manifest-missing");
    expect(errs(GOOD_BODY, GOOD_ROW, repo({ test: false }))).toContain("gate-no-test");
  });
  test("PROSE needs a reason; orphan rows fail", () => {
    expect(errs(GOOD_BODY, ["| R1.1 | s1 | none | none | PROSE: too short |"], repo())).toContain("prose-without-reason");
    expect(errs(GOOD_BODY, ["| R1.1 | s1 | none | none | PROSE: a judgment call no code can make |"], repo())).toEqual([]);
    expect(errs(GOOD_BODY, [...GOOD_ROW, "| R9.9 | s1 | g1 | x | GATE |"], repo())).toContain("orphan-matrix-row");
  });
  test("gate CLI evaluate: R14.6 BLOCK on missing playbook, PASS on covered", () => {
    expectBlock(evaluate({ playbook: "/nonexistent" }), "R14.6", "playbook-missing");
    const d = repo(); const f = join(d, "PLAYBOOK.md"); writeFileSync(f, pb(GOOD_BODY, GOOD_ROW));
    expectPass(evaluate({ playbook: f, repo: d }));
    writeFileSync(f, pb(GOOD_BODY + "\n- untagged", GOOD_ROW)); expectBlock(evaluate({ playbook: f, repo: d }), "R14.9", "untagged-rule");
  });
});

// The real playbook: required when BAE_REQUIRE_PLAYBOOK=1 (workspace and release checks); public CI cannot see the private workspace.
describe("the real playbook", () => {
  const p = resolvePlaybook();
  const required = process.env.BAE_REQUIRE_PLAYBOOK === "1";
  test("R14.6 every playbook rule has an owning skill and a gate", () => {
    if (!p) { expect(required).toBe(false); return; }
    const { errors, rows } = checkCoverage(readFileSync(p, "utf8"), join(import.meta.dir, "..", ".."));
    expect(errors).toEqual([]);
    expect(parseMatrix(readFileSync(p, "utf8")).length).toBe(rows.length);
  });
});

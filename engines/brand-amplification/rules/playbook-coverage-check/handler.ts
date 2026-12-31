#!/usr/bin/env bun
/**
 * playbook-coverage-check — playbook R14.6, R14.9. Fails closed when any playbook rule has no matrix row,
 * no owning skill (that cites the id), or no gate (with manifest entry and test), or a bullet has no rule id.
 * Input: { playbook: "/abs/PLAYBOOK.md", repo?: "/abs/plugin/root" }. Exit 0 PASS, 1 BLOCK.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { defineGate, F } from "../../lib/gate-kit";
import { checkCoverage } from "../../lib/playbook-coverage";

const REPO = resolve(dirname(import.meta.path), "..", "..");
export const gate = defineGate({
  slug: "playbook-coverage-check",
  rules: ["R14.6", "R14.9"],
  remediation: "Give every playbook rule an id, add its row to the section 17 matrix with an owning skill that cites the id and a gate (manifest playbook_rules + a test), or mark it PROSE with a reason. Then run `bun run scripts/sync-playbook-gates.ts` and re-check.",
  run(input) {
    if (!input.playbook || !existsSync(input.playbook)) return [F("R14.6", "playbook-missing", `playbook not found at ${input.playbook ?? "(unset)"}; cannot prove coverage (fail closed)`)];
    const { errors } = checkCoverage(readFileSync(input.playbook, "utf8"), input.repo ?? REPO);
    return errors.map((e) => F(e.code === "untagged-rule" || e.code === "missing-matrix-row" ? "R14.9" : "R14.6", e.code, `${e.id ?? ""} ${e.detail}`.trim()));
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();

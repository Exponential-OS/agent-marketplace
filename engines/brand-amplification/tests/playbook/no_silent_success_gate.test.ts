import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/no-silent-success-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const good = [
  { step: "stats:linkedin", ok: true, kind: "collect", landed: 14, receipt_ok: true },
  { step: "discover:pages", ok: true, kind: "discover", landed: 3, receipt_ok: true },
  { step: "actions", ok: true, kind: "action", attempted: 2, confirmed: 2 },
  { step: "learn:write-back", ok: true, kind: "learn", receipt_ok: true },
];
const run = (steps: any[], extra: any = {}) => evaluate({ loop: "metrics-learning", run_id: "r1", steps, ...extra });

describe("no-silent-success-gate", () => {
  test("PASS: every step landed real, verified data; a not_due skip is fine", () => {
    expectPass(run(good));
    expectPass(run([{ step: "loop", ok: true, kind: "skipped", skipped: "not_due" }]));
    expectPass(run(good, { exit_code: 0, summary_logged: true }));
  });
  test("R14.10 BLOCK: ok:true with landed 0 (the metrics-learning 0===0 receipt)", () => {
    expectBlock(run([{ step: "stats:x", ok: true, kind: "collect", landed: 0, receipt_ok: true }]), "R14.10", "empty-result-reported-ok");
    expectBlock(run([{ step: "stats:x", ok: true, kind: "collect", receipt_ok: true }]), "R14.10", "empty-result-reported-ok");
  });
  test("R14.10 BLOCK: no receipt, unconfirmed action, failed step, halted loop", () => {
    expectBlock(run([{ step: "s", ok: true, kind: "collect", landed: 3 }]), "R14.10", "receipt-missing");
    expectBlock(run([{ step: "a", ok: true, kind: "action", attempted: 2, confirmed: 1 }]), "R14.10", "unconfirmed-action");
    expectBlock(run([{ step: "a", ok: true, kind: "action" }]), "R14.10", "receipt-missing");
    expectBlock(run([{ step: "s", ok: false, kind: "collect", landed: 0 }]), "R14.10", "step-failed");
    expectBlock(run([{ step: "halt", ok: false, kind: "halt", halted: "no receipt for like" }]), "R14.10", "loop-halted");
    expectBlock(run(good, { halted: "boom" }), "R14.10", "loop-halted");
  });
  test("R14.10 BLOCK: the runner swallowed the failure (exit 0, no ALERT, no summary)", () => {
    const bad = [{ step: "s", ok: false, kind: "collect" }];
    expectBlock(run(bad, { exit_code: 0, alert_logged: true, summary_logged: true }), "R14.10", "failure-exit-zero");
    expectBlock(run(bad, { exit_code: 1, summary_logged: true }), "R14.10", "alert-missing");
    expectBlock(run(good, { exit_code: 0 }), "R14.10", "summary-missing");
    expectBlock(run(bad, { alert_logged: true, summary_logged: true }), "R14.10", "exit-code-missing");
  });
  test("R14.10 fail closed: no steps, empty steps, unknown kind, bad skip, non-object", () => {
    expectBlock(evaluate({}), "R14.10", "steps-missing");
    expectBlock(run([]), "R14.10", "no-steps-no-reason");
    expectBlock(run([{ step: "s", ok: true }]), "R14.10", "step-kind-missing");
    expectBlock(run([{ step: "s", ok: true, kind: "skipped" }]), "R14.10", "skip-reason-missing");
    expect(evaluate(null as any).verdict).toBe("BLOCK");
  });
});

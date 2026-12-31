import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/flywheel-sync-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const sync = { update: { essay_id: "e1", version: 3, updated_at: "2026-12-28T18:00:00Z" }, canonical: { version: 3 }, derived: [{ surface: "linkedin", id: "a", synced_version: 3 }, { surface: "x", id: "b", synced_version: 3 }] };
const record = { campaign: "c1", shipped: [{ surface: "linkedin", url: "https://l.test/1", at: "2026-12-28T18:00:00Z" }], performance: { pending_until: "2026-12-30" }, synced_at: "2026-12-28T18:10:00Z", event_at: "2026-12-28T18:00:00Z" };

describe("flywheel-sync-gate", () => {
  test("PASS: synced essay and complete record", () => { expectPass(evaluate({ ...sync, record })); });
  test("R5.7 BLOCK: stale canonical and stale derived item listed", () => {
    expectBlock(evaluate({ ...sync, canonical: { version: 2 } }), "R5.7", "canonical-stale");
    const r = evaluate({ ...sync, derived: [...sync.derived, { surface: "substack_note", id: "n", synced_version: 2 }] });
    expectBlock(r, "R5.7", "derived-stale");
    expect(r.findings.find((f) => f.code === "derived-stale")!.subject).toBe("substack_note:n");
  });
  test("R5.7 BLOCK: fail closed on missing version, derived list, and empty input", () => {
    expectBlock(evaluate({ canonical: { version: 3 }, derived: [] }), "R5.7", "update-version-missing");
    expectBlock(evaluate({ ...sync, derived: [] }), "R5.7", "derived-missing");
    expectBlock(evaluate({}), "R5.7", "input-missing");
  });
  test("R14.7 BLOCK: no shipped, incomplete shipped, no performance", () => {
    expectBlock(evaluate({ record: { ...record, shipped: [] } }), "R14.7", "shipped-missing");
    expectBlock(evaluate({ record: { ...record, shipped: [{ surface: "x" }] } }), "R14.7", "shipped-incomplete");
    expectBlock(evaluate({ record: { ...record, performance: undefined } }), "R14.7", "performance-missing");
  });
  test("R14.7 BLOCK: lag over limit (default and override), unparseable time", () => {
    expectBlock(evaluate({ record: { ...record, synced_at: "2026-12-28T18:16:00Z" } }), "R14.7", "sync-lag");
    expectPass(evaluate({ record: { ...record, synced_at: "2026-12-28T18:16:00Z" }, max_lag_minutes: 30 }));
    expectBlock(evaluate({ record: { ...record, synced_at: "soon" } }), "R14.7", "time-unparseable");
  });
  test("R14.7 BLOCK: bot-sourced rule not merged into playbook", () => {
    expectBlock(evaluate({ record: { ...record, source: "brand_management_bot_rule" } }), "R14.7", "bot-rule-unmerged");
    expectPass(evaluate({ record: { ...record, source: "brand_management_bot_rule", merged_into_playbook: true } }));
  });
  test("non-object input fails closed", () => { expect(evaluate(null as any).verdict).toBe("BLOCK"); });
});

import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/cadence-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

// Week of Mon 2026-12-21 (Pacific = UTC-8). 16:00Z = 08:00 PT, 18:00Z = 10:00 PT.
const NOW = "2026-12-20T00:00:00Z";
const it = (id: string, surface: string, at: string, extra: any = {}) => ({ id, surface, scheduled_at: at, status: "scheduled", priority_class: "other", ...extra });
const li = (n: number, day: number, hourZ = 18) => it(`li${n}`, "linkedin", `2026-12-${day}T${hourZ}:00:00Z`);
const base = () => [li(1, 21), li(2, 22, 16), li(3, 23), li(4, 24, 16), li(5, 25),
  it("x1", "x", "2026-12-22T18:00:00Z"), it("n1", "substack_notes", "2026-12-23T18:00:00Z"), it("t1", "threads", "2026-12-24T18:00:00Z"), it("i1", "instagram", "2026-12-25T18:00:00Z")];

describe("cadence-gate", () => {
  test("PASS: 5 LinkedIn Mon-Fri, every other surface present", () => { expectPass(evaluate({ items: base(), now: NOW })); });
  test("R8.1 BLOCK: LinkedIn on Sunday (Pacific); Sunday 23:00 PT is still Sunday", () => {
    expectBlock(evaluate({ items: [...base(), li(6, 27)], now: NOW }), "R8.1", "linkedin-sunday");
    expectBlock(evaluate({ items: [...base(), it("s", "linkedin", "2026-12-28T06:00:00Z")], now: NOW }), "R8.1", "linkedin-sunday");
  });
  test("R8.2 BLOCK: fewer than 5 LinkedIn posts in a touched week; floor is overridable", () => {
    expectBlock(evaluate({ items: base().slice(1), now: NOW }), "R8.2", "below-weekly-floor");
    expectPass(evaluate({ items: base().slice(1), floor: 4, now: NOW }));
  });
  test("R8.3 BLOCK: an active surface has no item that week", () => {
    expectBlock(evaluate({ items: base().filter((x) => x.surface !== "threads"), now: NOW }), "R8.3", "surface-missing-in-week");
  });
  test("R8.4 BLOCK: series item in a golden slot while brand_creation sits outside golden hours (also across DST)", () => {
    const items = base().map((x) => (x.id === "li2" ? { ...x, priority_class: "series" } : x.id === "li3" ? { ...x, priority_class: "brand_creation" } : x));
    expectBlock(evaluate({ items, now: NOW }), "R8.4", "series-in-golden-slot");
    // Tue 2026-07-14 15:00Z = 08:00 PDT (golden); same instant in winter would be 07:00 PST, also golden; 16:00Z in July is 09:00 PDT.
    const summer = [it("a", "linkedin", "2026-07-14T15:00:00Z", { priority_class: "series" }), it("b", "linkedin", "2026-07-15T18:00:00Z", { priority_class: "brand_creation" })];
    expectBlock(evaluate({ items: summer, now: "2026-07-10T00:00:00Z" }), "R8.4", "series-in-golden-slot");
  });
  test("R8.4 BLOCK: item scheduled before its dependency; unknown dependency", () => {
    expectBlock(evaluate({ items: base().map((x) => (x.id === "li1" ? { ...x, depends_on: "li3" } : x)), now: NOW }), "R8.4", "dependency-order");
    expectBlock(evaluate({ items: base().map((x) => (x.id === "li1" ? { ...x, depends_on: "ghost" } : x)), now: NOW }), "R8.4", "dependency-unknown");
  });
  test("R8.5 BLOCK: drop or skip; sharpen is allowed", () => {
    expectBlock(evaluate({ items: base(), relevance_decisions: [{ item_id: "li1", outcome: "skip" }], now: NOW }), "R8.5", "slot-skipped");
    expectBlock(evaluate({ items: base(), relevance_decisions: [{ item_id: "li1", outcome: "drop" }], now: NOW }), "R8.5", "slot-skipped");
    expectPass(evaluate({ items: base(), relevance_decisions: [{ item_id: "li1", outcome: "sharpen" }, { item_id: "li2", outcome: "ship" }], now: NOW }));
  });
  test("R8.6 BLOCK: pending missing fields, dropped as unavailable, overdue and not re-raised", () => {
    const p = { id: "p1", ask: "pick hook", deadline: "2026-12-19T00:00:00Z", default_action: "use A", last_raised_at: "2026-12-19T12:00:00Z", status: "open" };
    expectPass(evaluate({ items: base(), pending: [p], now: NOW }));
    expectBlock(evaluate({ items: base(), pending: [{ ...p, default_action: "" }], now: NOW }), "R8.6", "pending-field-missing");
    expectBlock(evaluate({ items: base(), pending: [{ ...p, status: "dropped", reason: "Anand unavailable" }], now: NOW }), "R8.6", "dropped-as-unavailable");
    expectBlock(evaluate({ items: base(), pending: [{ ...p, last_raised_at: "2026-12-17T00:00:00Z" }], now: NOW }), "R8.6", "pending-not-reraised");
  });
  test("fail closed: no items, unparseable time, non-object", () => {
    expectBlock(evaluate({ now: NOW }), "R8.2", "items-missing");
    expectBlock(evaluate({ items: [li(1, 21), it("bad", "x", "soon")], now: NOW }), "R8.2", "time-unparseable");
    expect(evaluate(null as any).verdict).toBe("BLOCK");
  });
});

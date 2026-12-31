import { expect } from "bun:test";
import type { Receipt } from "../../lib/gate-kit";
export const codes = (r: Receipt) => r.findings.map((f) => `${f.rule_id}:${f.code}`);
export const expectBlock = (r: Receipt, ruleId: string, code?: string) => {
  expect(r.verdict).toBe("BLOCK");
  expect(r.findings.some((f) => f.rule_id === ruleId && (!code || f.code === code))).toBe(true);
};
export const expectPass = (r: Receipt) => { expect(r.findings).toEqual([]); expect(r.verdict).toBe("PASS"); };

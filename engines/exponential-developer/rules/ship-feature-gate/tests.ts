import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import {
  ACTIVE_TTL_MS,
  readJudgeReceipt,
  JUDGE_RECEIPT_BLOCK_PATTERN,
  JUDGE_RECEIPT_MARKER,
  hasFreshActiveMarker,
  processInput,
  type ProcessOptions,
} from "./handler";

const tempDirs: string[] = [];

function tempActiveDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ship-feature-gate-active-"));
  tempDirs.push(dir);
  return join(dir, ".ship-feature", "active");
}

function options(activeDir = tempActiveDir(), now = new Date("2026-06-09T12:00:00Z")): ProcessOptions {
  return {
    activeDir,
    now,
    logPath: join(activeDir, "..", "log.jsonl"),
    env: {},
  };
}

function writeMarker(activeDir: string, started = "2026-06-09T11:00:00Z"): void {
  mkdirSync(activeDir, { recursive: true });
  writeFileSync(
    join(activeDir, "test.json"),
    JSON.stringify({
      ticket: "XOS-47",
      session: "test",
      branch: "feat/xos47-ship-feature-hardening",
      started,
    }) + "\n"
  );
}

// The fixed-timestamp form, kept as its own name because most tests do not care about the
// timestamp. It delegates rather than carrying a second copy of the template: two copies of
// the same eight lines was the bulk of Sonar's new-code duplication, and a template that
// exists twice is also the drift risk this whole ticket is about.
const FIXED_RECEIPT_TS = "2026-06-29T12:00:00Z";

function receipt(verdict: "GREEN" | "RED"): string {
  return receiptAt(verdict, FIXED_RECEIPT_TS);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("BLOCK: gh pr create without active marker", () => {
  const result = processInput({ command: "gh pr create --fill", cwd: "/tmp" }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("gh pr create");
  expect(result.message).toContain("WHAT: shipping op outside a /ship-feature run");
  expect(result.message).toContain("HOW: route through the ship-feature skill");
});

test("PASS: gh pr create with fresh active marker", () => {
  const activeDir = tempActiveDir();
  writeMarker(activeDir);
  const result = processInput({ command: "gh pr create --fill", cwd: "/tmp" }, options(activeDir));
  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("fresh /ship-feature active marker");
});

test("PASS: gh pr merge with judge receipt does not require active marker", () => {
  let request: unknown = null;
  const opts = options();
  opts.fetchPrBody = (args) => {
    request = args;
    return receipt("GREEN");
  };

  const result = processInput({ command: "gh pr merge 123 -R Exponential-OS/xos --auto --squash", cwd: "/tmp" }, opts);

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("cross-family judge receipt");
  expect(request).toEqual({ prArg: "123", repo: "Exponential-OS/xos", cwd: "/tmp" });
});

test("BLOCK: gh pr merge without judge receipt", () => {
  const opts = options();
  opts.fetchPrBody = () => "## Summary\nNo receipt here.\n";

  const result = processInput({ command: "gh pr merge 123 --auto --squash", cwd: "/tmp" }, opts);

  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("missing cross-family judge receipt");
  expect(result.message).toContain("WHAT: merge blocked — PR carries no cross-family judge receipt (XOS-138; the judge gate was skipped).");
  expect(result.message).toContain("ship-feature-judge-receipt:v1");
});

test("PASS: gh pr merge fetch failure fails open with warning log", () => {
  const activeDir = tempActiveDir();
  const opts = options(activeDir);
  mkdirSync(join(activeDir, ".."), { recursive: true });
  opts.fetchPrBody = (args) => {
    expect(args.prArg).toBe(null);
    return null;
  };

  const result = processInput({ command: "gh pr merge --auto --squash", cwd: "/tmp" }, opts);

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("WARNING: gh pr merge receipt fetch failed");
  const log = readFileSync(opts.logPath!, "utf8");
  expect(log).toContain("WARNING: XOS-138 gh pr view failed");
  expect(log).toContain('"fail_open":true');
});

test("receipt regex matches the exact canonical format for GREEN and RED", () => {
  expect(JUDGE_RECEIPT_BLOCK_PATTERN.test(receipt("GREEN"))).toBe(true);
  expect(JUDGE_RECEIPT_BLOCK_PATTERN.test(receipt("RED"))).toBe(true);
  expect(JUDGE_RECEIPT_BLOCK_PATTERN.test(receipt("GREEN").replace("- verdict: GREEN", "- verdict: YELLOW"))).toBe(false);
});

test("BLOCK: stale active marker does not authorize shipping", () => {
  const activeDir = tempActiveDir();
  writeMarker(activeDir, new Date(Date.parse("2026-06-09T12:00:00Z") - ACTIVE_TTL_MS - 1).toISOString());
  expect(hasFreshActiveMarker(options(activeDir))).toBe(false);
  const result = processInput({ command: "gh pr create --fill", cwd: "/tmp" }, options(activeDir));
  expect(result.verdict).toBe("BLOCK");
});

test("BLOCK: git push origin main without active marker", () => {
  const result = processInput({ command: "git push origin main", cwd: "/tmp" }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("git push to main");
});

test("BLOCK: git push origin HEAD:main without active marker", () => {
  const result = processInput({ command: "git push origin HEAD:main", cwd: "/tmp" }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("git push to main");
});

test("PASS: git push origin feat/x is not a main push", () => {
  const result = processInput({ command: "git push origin feat/x", cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
  expect(result.reason).toBe("not a shipping-class command");
});

test("PASS: read-only git commands do not block", () => {
  const result = processInput({ command: "git status", cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
});

test("BLOCK: railway up without active marker", () => {
  const result = processInput({ command: "railway up -y", cwd: "/tmp" }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("railway up");
});

test("BLOCK: direct ship-* command without active marker", () => {
  const result = processInput({ command: "ship-codi XOS-47", cwd: "/tmp" }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("ship-* command ship-codi");
});

test("BLOCK: package runner ship-* command without active marker", () => {
  const result = processInput({ command: "bun run ship-plugin", cwd: "/tmp" }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("bun run ship-plugin");
});

test("PASS: non-shipping command", () => {
  const result = processInput({ command: "bun test ./rules/ship-feature-gate/tests.ts", cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
});

test("PASS: SHIP_FEATURE_GATE_OFF bypasses the gate", () => {
  const opts = options();
  opts.env = { SHIP_FEATURE_GATE_OFF: "1" };
  const result = processInput({ command: "gh pr create --fill", cwd: "/tmp" }, opts);
  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("SHIP_FEATURE_GATE_OFF=1");
});

test("target is resolved from cwd", () => {
  const result = processInput({ command: "git push origin feat/x", cwd: "." }, options());
  expect(result.target).toBe(resolve("."));
});

// --- XOS-453: the merge gate's receipt check was two unanchored substring tests ---
// `body.includes(MARKER) && /^- verdict: (GREEN|RED)$/m.test(body)`. The marker and
// the verdict line did not have to be in the same block, or anywhere near each other,
// and the strict JUDGE_RECEIPT_BLOCK_PATTERN twelve lines above was never called by
// the handler. Each test below FAILS against that implementation.

function receiptAt(verdict: "GREEN" | "RED", ts: string): string {
  return `<!-- ${JUDGE_RECEIPT_MARKER} -->
## 🧪 Cross-family judge receipt
- verdict: ${verdict}
- families: google, openai
- cross_family: intact (2 distinct)
- flags: 0 — none
- escalated: no
- ts: ${ts}`;
}

// One helper for every "N minutes ago" timestamp in these tests. Repeating the
// Date/toISOString/replace triple inline pushed Sonar's new-code duplication to 3.6%
// against a 3% gate.
function isoMinutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
}

function mergeWith(body: string) {
  const activeDir = tempActiveDir();
  const opts = options(activeDir);
  mkdirSync(join(activeDir, ".."), { recursive: true });
  opts.fetchPrBody = () => body;
  const result = processInput({ command: "gh pr merge 123 --auto --squash", cwd: "/tmp" }, opts);
  return { result, log: readFileSync(opts.logPath!, "utf8") };
}

test("XOS-453 BLOCK: marker plus a stray verdict line in unrelated prose is not a receipt", () => {
  // The stray line must be a BARE `- verdict: GREEN` to exercise the old loose check:
  // JUDGE_VERDICT_LINE_PATTERN is anchored to end-of-line, so "- verdict: GREEN was the
  // outcome last week" never matched it and a test using that phrasing passes against the
  // unfixed handler — vacuous, proving nothing.
  const { result } = mergeWith(
    `## Summary\nMoved the judge wiring.\n\n<!-- ${JUDGE_RECEIPT_MARKER} -->\n\n` +
      "Notes from last week's review, before the rewrite:\n- verdict: GREEN\n\nNo judge ran on this PR.\n"
  );
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("missing cross-family judge receipt");
});

test("XOS-453 BLOCK: marker plus verdict line but no heading, families, flags or ts", () => {
  const { result, log } = mergeWith(`<!-- ${JUDGE_RECEIPT_MARKER} -->\n- verdict: GREEN\n`);
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("missing cross-family judge receipt");
  // A present-but-malformed block earns its own HOW: the remedy differs from "no receipt".
  expect(result.message).toContain("carries the `ship-feature-judge-receipt:v1` marker but no well-formed receipt block");
  expect(result.message).toContain("paste its block verbatim");
  expect(log).toContain('"receipt_block_malformed":true');
});

test("XOS-453: verdict comes from the newest receipt, not the first text match (Stage 5.7 rerun)", () => {
  // The accidental case: a stale GREEN, then a rerun that ended RED.
  const { result, log } = mergeWith(
    receiptAt("GREEN", "2026-06-29T12:00:00Z") + "\n\nRe-ran after the fix.\n\n" + receiptAt("RED", "2026-06-29T18:00:00Z")
  );
  expect(result.verdict).toBe("PASS"); // RED routes to human-merge by doctrine; it does not hard-block here
  expect(log).toContain('"receipt_verdict_value":"RED"');
  expect(result.reason).toContain("RED");
});

test("XOS-453: newest ts wins over document order", () => {
  // Newest receipt appears FIRST, so a last-match rule would wrongly report RED.
  const { result, log } = mergeWith(
    receiptAt("GREEN", "2026-06-30T09:00:00Z") + "\n\nEarlier run, kept for history:\n\n" + receiptAt("RED", "2026-06-29T12:00:00Z")
  );
  expect(result.verdict).toBe("PASS");
  expect(log).toContain('"receipt_verdict_value":"GREEN"');
});

test("XOS-453: a real full receipt still passes and records its verdict", () => {
  const { result, log } = mergeWith(receipt("GREEN"));
  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("cross-family judge receipt");
  expect(log).toContain('"receipt_verdict_value":"GREEN"');
});

// Substitute only the documented placeholders and alternatives; never copy the block.
function documentedReceipt(): string {
  const skill = readFileSync(new URL("../../skills/ship-feature/SKILL.md", import.meta.url), "utf8");
  const block = skill.match(/```markdown\r?\n(<!-- ship-feature-judge-receipt:v1 -->\r?\n## 🧪 Cross-family judge receipt[\s\S]*?)\r?\n```/)?.[1];
  expect(block, "SKILL.md Stage 6 receipt template missing").toBeDefined();
  return block!
    .replace("GREEN | RED", "GREEN")
    .replace(/<comma list[^\n]+>/, "google, openai")
    .replace(/intact \(N distinct\)[^\n]*/, "intact (2 distinct)")
    .replace("<count>", "0").replace('<one-line summary or "none">', "none")
    .replace("yes | no", "no").replace("<ISO8601>", "2026-06-29T12:00:00Z");
}

test("XOS-484 SKILL.md extracted template agrees with validator", () => {
  expect(readJudgeReceipt(documentedReceipt()),
    "skills/ship-feature/SKILL.md and rules/ship-feature-gate/handler.ts have diverged").toEqual({
      verdict: "GREEN", ts: "2026-06-29T12:00:00Z", degraded: false, artifactSha256: null,
    });
});

test("XOS-484 old six-line receipt rejected with required-line guidance", () => {
  const old = receipt("GREEN").replace("- cross_family: intact (2 distinct)\n", "");
  expect(readJudgeReceipt(old)).toHaveProperty("malformed");
  expect(mergeWith(old).result.message).toContain("cross_family line is required");
});

test("XOS-474 family count and token mutations rejected", () => {
  expect(readJudgeReceipt(receipt("GREEN"))?.degraded).toBe(false);
  for (const families of ["nobody", "google; openai", "google,", ""]) {
    expect(readJudgeReceipt(receipt("GREEN").replace("google, openai", families))).toHaveProperty("malformed");
  }
});

for (const [health, expected] of [
  ["⚠ DEGRADED — anthropic lane down (timeout)", true],
  ["unknown (judge <4.35.0)", null],
  ["unknown (judge < 4.35.0 — upgrade to surface degradation)", null],
] as const) {
  test(`XOS-484 health parsed: ${health}`, () => {
    expect(readJudgeReceipt(receipt("GREEN").replace("intact (2 distinct)", health))?.degraded).toBe(expected);
  });
}

test("XOS-484 unrecognized health is malformed", () => {
  expect(readJudgeReceipt(receipt("GREEN").replace("intact (2 distinct)", "looks fine"))).toHaveProperty("malformed");
});

for (const fence of ["```markdown", "```text", "~~~", "```unterminated"]) {
  test(`XOS-474 quoted receipt excluded: ${fence}`, () => {
    const end = fence === "```unterminated" ? "" : `\n${fence.slice(0, 3)}`;
    const result = readJudgeReceipt(`${fence}\n${receipt("GREEN")}${end}`);
    console.log(`FENCED ${fence}: ${JSON.stringify(result)}`);
    expect(result).toBeNull();
  });
}

test("XOS-474 live receipt wins alongside fenced receipt", () => {
  expect(readJudgeReceipt(`${receipt("RED")}\n\n~~~markdown\n${receiptAt("GREEN", "2026-07-01T00:00:00Z")}\n~~~`)?.verdict).toBe("RED");
});

for (const ts of ["2026-02-30T12:00:00Z", "2026-02-29T12:00:00+01:00", "2026-06-29T24:00:00Z", "2026-06-29T12:00:00+24:00"]) {
  test(`XOS-474 invalid calendar/offset rejected: ${ts}`, () => {
    expect(readJudgeReceipt(receiptAt("GREEN", ts))).toHaveProperty("malformed");
  });
}

test("XOS-474 future skew boundaries", () => {
  const now = new Date("2026-12-12T09:00:00Z");
  expect(readJudgeReceipt(receiptAt("GREEN", "2026-12-13T10:00:00Z"), now)).toHaveProperty("malformed");
  expect(readJudgeReceipt(receiptAt("GREEN", "2026-12-12T09:04:00Z"), now)).not.toHaveProperty("malformed");
  expect(readJudgeReceipt(receiptAt("GREEN", "2026-12-13T09:00:00.0001Z"), now)).toHaveProperty("malformed");
});

test("XOS-474 far-future GREEN cannot outrank real RED", () => {
  expect(readJudgeReceipt(`${receiptAt("GREEN", "2099-01-01T00:00:00Z")}\n${receipt("RED")}`)).toHaveProperty("malformed");
});

test("XOS-474 arbitrary fractional precision beats document order", () => {
  expect(readJudgeReceipt(`${receiptAt("GREEN", "2026-06-29T12:00:00.0009Z")}\n${receiptAt("RED", "2026-06-29T12:00:00.0001Z")}`)?.verdict).toBe("GREEN");
  expect(readJudgeReceipt(`${receiptAt("GREEN", "2026-06-29T12:00:00.0000000009Z")}\n${receiptAt("RED", "2026-06-29T12:00:00.0000000001Z")}`)?.verdict).toBe("GREEN");
});

test("XOS-474 equivalent timestamps tie to later block", () => {
  expect(readJudgeReceipt(`${receiptAt("GREEN", "2026-06-29T12:00:00.10Z")}\n${receiptAt("RED", "2026-06-29T13:00:00.100+01:00")}`)?.verdict).toBe("RED");
});

test("XOS-484 optional artifact parsed or null", () => {
  expect(readJudgeReceipt(receipt("GREEN"))?.artifactSha256).toBeNull();
  expect(readJudgeReceipt(`${receipt("GREEN")}\n- artifact: sha256:${"aB".repeat(32)}`)?.artifactSha256).toBe("aB".repeat(32));
});

for (const hash of ["a".repeat(63), "a".repeat(65), "g".repeat(64), ""]) {
  test(`XOS-484 malformed artifact rejected (${hash.length}, ${hash[0]})`, () => {
    expect(readJudgeReceipt(`${receipt("GREEN")}\n- artifact: sha256:${hash}`)).toHaveProperty("malformed");
  });
}

test("XOS-484 CRLF receipt accepted", () => {
  expect(readJudgeReceipt(receipt("GREEN").replaceAll("\n", "\r\n"))).not.toHaveProperty("malformed");
});
test("XOS-484 malformed artifact spacing cannot hide an optional field", () => {
  expect(readJudgeReceipt(`${receipt("GREEN")}\n- artifact:sha256:${"a".repeat(64)}`)).toHaveProperty("malformed");
});


for (const [field, mutate] of [
  ["cross_family", (s: string) => s.replace("intact (2 distinct)", "invalid health")],
  ["artifact", (s: string) => s + "\n- artifact: broken"],
  ["cross_family", (s: string) => s.replace("intact (2 distinct)", "intact (9 distinct)")],
  ["cross_family", (s: string) => s.replace("- cross_family: intact (2 distinct)\n", "")],
] as const) {
  test(`XOS-484 malformed newer RED cannot vanish: ${field}`, () => {
    const body = receipt("GREEN") + "\n" + mutate(receiptAt("RED", "2026-06-30T12:00:00Z"));
    expect(readJudgeReceipt(body)).toHaveProperty("malformed.field", field);
    const { result } = mergeWith(body);
    expect(result.verdict).toBe("BLOCK");
    if (field !== "artifact") expect(result.message).toContain("line 13");
    if (field === "artifact") expect(result.message).toContain("line 17");
  });
}

for (const health of ["⚠️ DEGRADED — google lane down (timeout)", "⚠ DEGRADED — google, openai lanes down (both timed out)"]) {
  test(`XOS-484 legitimate degraded variant: ${health}`, () => {
    expect(readJudgeReceipt(receipt("RED").replace("intact (2 distinct)", health))).toHaveProperty("degraded", true);
  });
}

test("XOS-484 counts distinct normalized families, never comma entries", () => {
  for (const families of ["google, google", "google, Google"]) {
  const duplicate = receipt("GREEN").replace("google, openai", families);
  expect(readJudgeReceipt(duplicate)).toHaveProperty("malformed.field", "cross_family");
  expect(readJudgeReceipt(duplicate.replace("2 distinct", "1 distinct"))).toHaveProperty("malformed.field", "cross_family");
  expect(readJudgeReceipt(duplicate.replace("2 distinct", "0 distinct"))).toHaveProperty("malformed");
  }
});

test("XOS-484 six minutes ahead is malformed; four minutes is accepted", () => {
  const now = new Date("2026-12-12T09:00:00Z");
  expect(readJudgeReceipt(receiptAt("GREEN", "2026-12-12T09:04:00Z"), now)).toHaveProperty("verdict", "GREEN");
  expect(readJudgeReceipt(receiptAt("GREEN", "2026-12-12T09:06:00Z"), now)).toHaveProperty("malformed.field", "ts");
});

for (const health of ["intact (2 distinct)", "⚠ DEGRADED — google lane down (timeout)"]) {
  test(`XOS-484 conflict visible without RED dominance: ${health}`, () => {
    const body = receipt("RED").replace("intact (2 distinct)", health) + "\n" + receiptAt("GREEN", "2026-06-30T12:00:00Z");
    expect(readJudgeReceipt(body)).toMatchObject({ verdict: "GREEN", conflict: { sawRed: true, sawDegraded: health.startsWith("⚠") } });
    const { result, log } = mergeWith(body);
    expect(result.verdict).toBe("PASS");
    expect(result.message).toContain("CONFLICT");
    expect(log).toContain('"receipt_conflict"');
  });
}

for (const eol of ["\n", "\r\n", "\r"]) {
  test(`XOS-484 live and fenced line endings ${JSON.stringify(eol)}`, () => {
    expect(readJudgeReceipt(receipt("GREEN").replaceAll("\n", eol))).toHaveProperty("verdict", "GREEN");
    expect(readJudgeReceipt(("```text\n" + receipt("GREEN") + "\n```").replaceAll("\n", eol))).toBeNull();
  });
}

test("XOS-484 literal markers preserve live and commented receipts", () => {
  expect(readJudgeReceipt(receipt("GREEN"))).toHaveProperty("verdict", "GREEN");
  expect(readJudgeReceipt("<!-- hidden\n" + receipt("GREEN") + "\n-->" )).toHaveProperty("verdict", "GREEN");
});

test("XOS-484 comment backticks cannot desync downstream fences", () => {
  expect(readJudgeReceipt("<!--\n```\n-->\n```text\n" + receipt("GREEN") + "\n```" )).toBeNull();
  expect(readJudgeReceipt("``` <!-- inline -->\n" + receipt("GREEN") + "\n```" )).toBeNull();
});

for (const [shape, body] of [
  ["fence", "`".repeat(100_000) + "\r" + receipt("GREEN")],
  ["degraded", receipt("RED").replace("intact (2 distinct)", "⚠ DEGRADED — " + " lane down (a) ".repeat(8000) + "!")],
]) {
  test(`XOS-484 linear adversarial ${shape}`, () => {
    const start = performance.now();
    const result = readJudgeReceipt(body);
    const ms = performance.now() - start;
    console.log(`ReDoS ${shape}: ${body.length} chars, ${ms.toFixed(3)} ms`);
    expect(ms).toBeLessThan(500);
    if (shape === "fence") expect(result).toBeNull();
    else expect(result).toHaveProperty("malformed.field", "cross_family");
  });
}

test("XOS-484 degraded-only history is a conflict even without RED", () => {
  const prior = receipt("GREEN").replace("intact (2 distinct)", "⚠️ DEGRADED — google lane down (timeout)");
  expect(readJudgeReceipt(prior + "\n" + receiptAt("GREEN", "2026-06-30T12:00:00Z")))
    .toMatchObject({ verdict: "GREEN", conflict: { sawRed: false, sawDegraded: true } });
});


test("XOS-484 malformed inline live marker cannot disappear behind older GREEN", () => {
  expect(readJudgeReceipt(receipt("GREEN") + "\nextra " + receipt("RED")))
    .toHaveProperty("malformed.field", "marker");
});

// Round 3: receipt validity and authority are separate decisions.
const round3Now = new Date("2026-12-12T09:00:00Z");
const round3BestTs = "2026-06-30T12:00:00Z";
const round3Best = receiptAt("GREEN", round3BestTs);
const round3Old = receiptAt("RED", "2026-06-29T12:00:00Z");
const legacyReceipt = (s: string) => s.replace("- cross_family: intact (2 distinct)\n", "");
const malformedHealth = (s: string) => s.replace("intact (2 distinct)", "invalid health");

for (const [name, stale, count] of [
  ["legacy six-line", legacyReceipt(round3Old), 1],
  ["malformed cross_family", malformedHealth(round3Old), 1],
  ["two malformed blocks", legacyReceipt(round3Old) + "\n" + malformedHealth(round3Old), 2],
  ["malformed families", round3Old.replace("google, openai", "google; openai"), 1],
  ["malformed artifact", round3Old + "\n- artifact: broken", 1],
] as const) {
  test(`XOS-484 round 3 stale ${name} is reported without blocking`, () => {
    for (const body of [stale + "\n" + round3Best, round3Best + "\n" + stale]) {
      const parsed = readJudgeReceipt(body, round3Now);
      expect(parsed).toMatchObject({ verdict: "GREEN", ts: round3BestTs, staleMalformed: count });
      expect(parsed).not.toHaveProperty("malformed");
      const { result, log } = mergeWith(body);
      expect(result.verdict).toBe("PASS");
      expect(result.message).toContain(`${count} stale malformed receipt(s) ignored`);
      expect(log).toContain(`"receipt_stale_malformed":${count}`);
    }
  });
}

for (const [name, ts] of [
  ["newer", "2026-07-01T12:00:00Z"],
  ["same timestamp", round3BestTs],
  ["equivalent offset timestamp", "2026-06-30T13:00:00+01:00"],
  ["no ts", null],
  ["unparseable ts", "not-a-date"],
  ["invalid calendar", "2026-02-30T12:00:00Z"],
  ["future ts", "2099-01-01T00:00:00Z"],
] as const) {
  test(`XOS-484 round 3 potentially authoritative malformed: ${name}`, () => {
    const malformed = malformedHealth(ts === null
      ? round3Old.replace(/\n- ts: .+$/, "")
      : receiptAt("RED", ts));
    for (const body of [malformed + "\n" + round3Best, round3Best + "\n" + malformed]) {
      expect(readJudgeReceipt(body, round3Now)).toHaveProperty("malformed");
      expect(mergeWith(body).result.verdict).toBe("BLOCK");
    }
  });
}

// Round 4: corrected health contract and clock-skew ordering.
test("XOS-484 intact requires at least two distinct families", () => {
  expect(readJudgeReceipt(receipt("GREEN").replace("google, openai", "google").replace("2 distinct", "1 distinct")))
    .toHaveProperty("malformed.field", "cross_family");
  expect(readJudgeReceipt(receipt("GREEN"))).toHaveProperty("degraded", false);
});
for (const health of ["unknown (judge <4.35.0)", "⚠ DEGRADED — google lane down (timeout)"]) {
  test(`XOS-484 every health validates family syntax: ${health}`, () => {
    const base = receipt("GREEN").replace("intact (2 distinct)", health);
    for (const families of ["", "google,", "google; openai", " , "]) {
      expect(readJudgeReceipt(base.replace("google, openai", families))).toHaveProperty("malformed.field", "families");
    }
    expect(readJudgeReceipt(base.replace("google, openai", "nobody"))).toHaveProperty("verdict", "GREEN");
  });
}
for (const health of ["unknown (judge <4.35.0)", "⚠ DEGRADED — google lane down (timeout)"]) {
  test(`XOS-484 conflict survives winning health ${health}`, () => {
    const prior = receipt("GREEN").replace("intact (2 distinct)", "⚠ DEGRADED — google lane down (timeout)");
    const winner = receiptAt("GREEN", round3BestTs).replace("intact (2 distinct)", health);
    expect(readJudgeReceipt(prior + "\n" + winner)).toHaveProperty("conflict.sawDegraded", true);
  });
}
for (const health of ["intact (2 distinct)", "intact (2 distinct families)"]) {
  test(`XOS-484 intact wording and trailing whitespace: ${health}`, () => {
    const body = receipt("GREEN").replace("intact (2 distinct)", health) + "\n- artifact: sha256:" + "a".repeat(64);
    expect(readJudgeReceipt(body.split("\n").map(line => line + " \t").join("\n"))).toHaveProperty("degraded", false);
  });
}
for (const family of ["google.vertex", "open_ai", "google/vertex"]) {
  test(`XOS-484 family punctuation: ${family}`, () => {
    expect(readJudgeReceipt(receipt("GREEN").replace("google, openai", family + ", other"))).toHaveProperty("degraded", false);
    expect(readJudgeReceipt(receipt("GREEN").replace("google, openai", family + ", " + family.toUpperCase()))).toHaveProperty("malformed.field", "cross_family");
  });
}
test("XOS-484 non-future RED outranks skewed GREEN in either document order", () => {
  const red = receiptAt("RED", "2026-12-12T08:59:00Z");
  const green = receiptAt("GREEN", "2026-12-12T09:04:00Z");
  for (const body of [red + "\n" + green, green + "\n" + red]) {
    expect(readJudgeReceipt(body, round3Now)).toMatchObject({ verdict: "RED", conflict: { sawRed: true } });
  }
  expect(readJudgeReceipt(green, round3Now)).toHaveProperty("verdict", "GREEN");
});
test("XOS-484 newest ordering within future-only and non-future groups", () => {
  for (const hour of ["08", "09"]) {
    const newer = receiptAt("GREEN", `2026-12-12T${hour}:04:00Z`);
    const older = receiptAt("RED", `2026-12-12T${hour}:01:00Z`);
    expect(readJudgeReceipt(newer + "\n" + older, round3Now)).toHaveProperty("verdict", "GREEN");
  }
});
test("XOS-484 sub-millisecond future cannot outrank exactly-now receipt", () => {
  expect(readJudgeReceipt(receiptAt("RED", "2026-12-12T09:00:00Z") + "\n" + receiptAt("GREEN", "2026-12-12T09:00:00.0001Z"), round3Now)).toHaveProperty("verdict", "RED");
});
test("XOS-484 disproven marker-on-fence attack still blocks", () => {
  const body = "``` <!-- ship-feature-judge-receipt:v1 -->\n- ts: 2020-01-01T00:00:00Z\n\n```markdown\n" + receipt("GREEN") + "\n```";
  expect(readJudgeReceipt(body)).toBeNull();
  expect(mergeWith(body).result.verdict).toBe("BLOCK");
});

// Round 5: the authority ordering must also govern malformed-block staleness.
test("XOS-484 future GREEN cannot hide a non-future malformed RED", () => {
  const green = receiptAt("GREEN", "2026-12-12T09:04:00Z");
  const red = malformedHealth(receiptAt("RED", "2026-12-12T08:59:00Z"));
  for (const body of [green + "\n" + red, red + "\n" + green]) {
    expect(readJudgeReceipt(body, round3Now)).toHaveProperty("malformed.field", "cross_family");

  }
  const now = Date.now();
  const liveGreen = receiptAt("GREEN", new Date(now + 4 * 60_000).toISOString());
  const liveRed = malformedHealth(receiptAt("RED", new Date(now - 60_000).toISOString()));
  expect(mergeWith(liveGreen + "\n" + liveRed).result.verdict).toBe("BLOCK");
});
test("XOS-484 older non-future malformed remains stale", () => {
  expect(readJudgeReceipt(round3Best + "\n" + malformedHealth(round3Old), round3Now))
    .toMatchObject({ verdict: "GREEN", staleMalformed: 1 });
});
for (const [name, prefix] of [
  ["inline token", "Document the token `<!--` here.\n\n"],
  ["fence info", "```text <!--\nhidden\n```\n"],
  ["multi-backtick span", "Document ``some ` <!-- token`` here.\n"],
]) {
  test(`XOS-484 inert comment opener in ${name}`, () => {
    expect(readJudgeReceipt(prefix + receipt("GREEN"))).toHaveProperty("verdict", "GREEN");
  });
}
test("XOS-484 backticked comment token in flags cannot erase next receipt", () => {
  for (const summary of ["document `<!--` token", "`<!--`"]) {
    const prior = receipt("GREEN").replace(/- flags: .+/, "- flags: 1 — " + summary);
    expect(readJudgeReceipt(prior)).toHaveProperty("verdict", "GREEN");
    expect(readJudgeReceipt(prior + "\n" + receiptAt("RED", round3BestTs)))
      .toMatchObject({ verdict: "RED", conflict: { sawRed: true } });
  }
});
test("XOS-484 receipt buried in multiline HTML comment is accepted", () => {
  // Deliberately reversed in round 7: hiding a self-attested receipt is cosmetic,
  // not a bypass; comment lexing rejected valid receipts in ordinary prose.
  expect(readJudgeReceipt("<!-- hidden\nprose\n" + receipt("GREEN") + "\n-->" )).toHaveProperty("verdict", "GREEN");
});
for (const [name, health] of [
  ["parenthesized note", "⚠ DEGRADED — google lane down (timeout); this review (T3) was NOT truly cross-family"],
  ["semicolon note", "⚠ DEGRADED — google lane down (timeout); retry; still unavailable"],
  ["nested reason", "⚠ DEGRADED — google lanes down (timeout (upstream (503)))"],
  ["no note", "⚠ DEGRADED — google lane down (timeout)"],
]) {
  test(`XOS-484 structured DEGRADED ${name}`, () => {
    expect(readJudgeReceipt(receipt("GREEN").replace("intact (2 distinct)", health)))
      .toHaveProperty("degraded", true);
  });
}
for (const [name, prefix, health] of [
  ["unmatched inline runs", Array.from({ length: 700 }, (_, i) => "`".repeat(i + 1) + "x ").join(""), "intact (2 distinct)"],
  ["nested reason", "", "⚠ DEGRADED — google lane down (" + "(".repeat(100_000) + "timeout" + ")".repeat(100_001)],
  ["unclosed reason", "", "⚠ DEGRADED — google lane down (" + "(".repeat(100_000) + "timeout"],
]) {
  test(`XOS-484 round 5 linear adversarial ${name}`, () => {
    const body = prefix + "\n" + receipt("GREEN").replace("intact (2 distinct)", health);
    const start = performance.now();
    const result = readJudgeReceipt(body);
    const ms = performance.now() - start;
    console.log(`ReDoS ${name}: ${body.length} chars, ${ms.toFixed(3)} ms`);
    expect(ms).toBeLessThan(500);
    if (name === "nested reason") expect(result).toHaveProperty("degraded", true);
    if (name === "unclosed reason") expect(result).toHaveProperty("malformed.field", "cross_family");
  });
}

// Context invariance: compare the complete parsed result, including RED history.
// Bare runs >=3 at line start are fences, not stray inline delimiters.
const contextCases = [
  ["multi-line code span containing <!--","Prose `first line\n<!--\nlast line` here.",false],
  ["backtick inside a comment pairing outward","<!-- note ` --> Prose `tail here.",false],
  ["same-line comment + code span","<!-- note ` --> some `code` here.",false],
  ["backslash-escaped backtick before <!--","Prose \\` before <!--",false],
  ["TAB-indented code line containing <!--","\t<!--",false],
  ["single stray backtick", "Literal unmatched ` here.", false],
  ["two stray backticks", "Literal unmatched `` here.", false],
  ["three stray backticks", "Literal unmatched ``` here.", false],
  ["four stray backticks", "Literal unmatched ```` here.", false],
  ["escaped backtick", "Literal \\` here.", false],
  ["unclosed comment in inline code", "Document `<!--` here.", false],
  ["unclosed comment in fenced code", "~~~text\n<!--\n~~~", false],
  ["complete HTML comment", "<!-- note ` unclosed -->\n\nsome `code` here", false],
  ["comment opener in fence info", "~~~text <!--\nprose\n~~~", false],
  ["unterminated prose fence", "~~~text\nonly prose", true],
  ["line of 200 backticks (unterminated fence)", "`".repeat(200), true],
  ["mid-sentence tildes", "Prose containing ~~~ mid-sentence.", false],
  ["four-space-indented comment opener", "    <!--", false],
  ["standalone three backticks (unterminated fence)", "`".repeat(3), true],
  ["standalone four backticks (unterminated fence)", "`".repeat(4), true],
] as const;
for (const [name, context, hidesFollowing] of contextCases) {
  for (const side of ["prepend", "append"] as const) {
    test(`XOS-484 context invariant: ${side} ${name}`, () => {
      // Include every delimiter width so global pairing cannot pass accidentally.
      const good = receipt("GREEN").replace("0 — none", "1 — `timeout`; ``two``; ```three```; ````four````");
      expect(readJudgeReceipt(good, round3Now)).toHaveProperty("verdict", "GREEN");
      const body = side === "prepend" ? context + "\n\n" + good : good + "\n\n" + context;
      if (side === "prepend") console.log(`CONTEXT ${name}: ${JSON.stringify(readJudgeReceipt(body, round3Now))}`);
      expect(readJudgeReceipt(body, round3Now), `${side}: ${name}`)
        .toEqual(side === "prepend" && hidesFollowing ? null : readJudgeReceipt(good, round3Now));
    });
  }
}
for (const verdict of ["GREEN", "RED"] as const) {
  test(`XOS-484 reproduced stray backtick before ${verdict} flags`, () => {
    const good = receipt(verdict).replace("0 — none", "1 — `timeout`");
    const result = readJudgeReceipt("Literal unmatched ` here.\n\n" + good, round3Now);
    console.log(`REPRO ${verdict}: ${JSON.stringify(result)}`);
    expect(result).toEqual(readJudgeReceipt(good, round3Now));
  });
}
test("XOS-484 reproduced comment backtick cannot erase comment closer", () => {
  const result = readJudgeReceipt("<!-- note ` unclosed -->\n\nsome `code` here\n\n" + receipt("GREEN"), round3Now);
  console.log(`REPRO comment: ${JSON.stringify(result)}`);
  expect(result).toEqual(readJudgeReceipt(receipt("GREEN"), round3Now));
});
for (const [name, wrap] of [
  ["fenced receipt", (s: string) => "~~~text\n" + s + "\n~~~"],
] as const) {
  test(`XOS-484 hidden invariant: ${name}`, () => {
    expect(readJudgeReceipt(wrap(receipt("GREEN")), round3Now), name).toBeNull();
  });
}

test("XOS-484 comment-wrapped context invariant", () => {
  // Round 7 reverses comment hiding: a self-attested receipt is no more trusted
  // in plain view, and comment lexing creates false positives.
  const good = receipt("GREEN");
  expect(readJudgeReceipt("<!-- hidden\n" + good + "\n-->", round3Now))
    .toEqual(readJudgeReceipt(good, round3Now));
});

// XOS-484 round 8. Mentioning the marker is not a receipt attempt.
//
// Before this rule, `if (!lines[i].includes(marker)) continue` admitted ANY line containing
// the marker. A prose mention has no `- ts:` in its window, so it was unorderable, so it
// failed closed, so it hard-blocked a valid receipt below it. The PR body for this very
// change mentions the marker token and would have blocked itself.
test("XOS-484 marker mentioned in inline code does not block a valid receipt", () => {
  const ts = isoMinutesAgo(5);
  const body = "This PR changes the `<!-- " + JUDGE_RECEIPT_MARKER + " -->` marker handling.\n\n" + receiptAt("GREEN", ts);
  expect(readJudgeReceipt(body)).toMatchObject({ verdict: "GREEN", ts });
});

test("XOS-484 blockquoted marker does not block a valid receipt", () => {
  const ts = isoMinutesAgo(5);
  const body = "> <!-- " + JUDGE_RECEIPT_MARKER + " -->\n> (an older receipt)\n\n" + receiptAt("GREEN", ts);
  expect(readJudgeReceipt(body)).toMatchObject({ verdict: "GREEN", ts });
});

test("XOS-484 indented marker is a mention, not an attempt", () => {
  const ts = isoMinutesAgo(5);
  const body = "\t<!-- " + JUDGE_RECEIPT_MARKER + " -->\n\n" + receiptAt("GREEN", ts);
  expect(readJudgeReceipt(body)).toMatchObject({ verdict: "GREEN", ts });
});

test("XOS-484 a bare marker line with no receipt after it is ignored, not malformed", () => {
  const body = "<!-- " + JUDGE_RECEIPT_MARKER + " -->\n\nsome unrelated prose";
  expect(readJudgeReceipt(body)).toBeNull();
});

// The round-2 protection must survive the mention rule: a GENUINE attempt that fails to
// parse and ranks newer-or-equal still fails closed.
test("XOS-484 a newer genuine attempt that fails to parse still blocks", () => {
  const older = isoMinutesAgo(60);
  const newer = isoMinutesAgo(5);
  const broken = receiptAt("RED", newer).replace("intact (2 distinct)", "banana");
  const result = readJudgeReceipt(receiptAt("GREEN", older) + "\n\n" + broken);
  expect(result).toMatchObject({ malformed: { field: "cross_family" } });
});

// Known and deliberate: an unbalanced fence delimiter inside an HTML comment flips parity,
// so a later fenced receipt reads as live. Pinned so a future reader does not "discover"
// it and rebuild the Markdown lexer that rounds 2-7 proved to be a losing game. It grants
// nothing self-attestation does not: the same author could paste the receipt unfenced.
test("XOS-484 KNOWN: a bare fence inside an HTML comment flips parity (accepted deliberately)", () => {
  const ts = isoMinutesAgo(5);
  const body = "<!--\n```\n-->\n```\n" + receiptAt("GREEN", ts) + "\n```";
  expect(readJudgeReceipt(body)).toMatchObject({ verdict: "GREEN" });
});

test("XOS-484 the ordinary fenced quote is still excluded", () => {
  const ts = isoMinutesAgo(5);
  expect(readJudgeReceipt("```markdown\n" + receiptAt("GREEN", ts) + "\n```")).toBeNull();
});

// XOS-484 round 8. An indented genuine receipt must be DIAGNOSED, never silently skipped.
// Markdown allows up to three leading spaces before a construct stops being that construct,
// and the fence rule already uses that allowance. Without it, a receipt pasted under a list
// item vanishes instead of blocking — the vanishing-RED failure in a narrower disguise.
test("XOS-484 a 3-space-indented broken receipt still blocks rather than vanishing", () => {
  const older = isoMinutesAgo(60);
  const newer = isoMinutesAgo(5);
  const indentedBroken = receiptAt("RED", newer)
    .replace("intact (2 distinct)", "banana")
    .split("\n").map(line => "   " + line).join("\n");
  const result = readJudgeReceipt(receiptAt("GREEN", older) + "\n\n" + indentedBroken);
  expect(result).toHaveProperty("malformed");
});


// ─── merged from origin/main (XOS-364 exit-contract tests, #59) during the 2026-12-14 rebase ───
// Appended rather than spliced: the conflict boundary cut through a test function on both
// sides, so inserting main's block at the conflict point separated a test body from its
// closing `});`. Order is irrelevant to bun. Closing restored below.


// XOS-364. Measured on one machine 2026-12-12: 55 markers in ~/.ship-feature/active, 0
// carrying any heartbeat field, 55 carrying `started`, 0 fresh by ACTIVE_TTL_MS. Since the
// gate's only allow-path is `hasFreshActiveMarker() -> PASS, else BLOCK`, it blocked every
// shipping-class command on the machine, including inside the live run it exists to permit
// -- and a human had been hand-authoring marker JSON to get past it (a note recording that
// workaround is still sitting in one of the markers).
function writeMarkerWith(activeDir: string, data: Record<string, unknown>): void {
  mkdirSync(activeDir, { recursive: true });
  writeFileSync(join(activeDir, "test.json"), JSON.stringify(data, null, 2) + "\n");
}

test("XOS-364: an old claim with a fresh heartbeat is live (was BLOCKED)", () => {
  const activeDir = tempActiveDir();
  const now = new Date("2026-06-09T12:00:00Z");
  writeMarkerWith(activeDir, {
    ticket: "XOS-364",
    session: "s",
    started: "2026-05-17T09:00:00Z",
    heartbeat: "2026-06-09T11:58:00Z",
  });
  expect(hasFreshActiveMarker(options(activeDir, now))).toBe(true);
});

test("XOS-364: a stale heartbeat is dead even with a recent claim", () => {
  const activeDir = tempActiveDir();
  const now = new Date("2026-06-09T12:00:00Z");
  writeMarkerWith(activeDir, {
    ticket: "XOS-364",
    session: "s",
    started: "2026-06-09T11:59:00Z",
    heartbeat: "2026-06-09T02:00:00Z",
  });
  expect(hasFreshActiveMarker(options(activeDir, now))).toBe(false);
});

test("XOS-364: markers predating the change (started only) behave exactly as before", () => {
  const now = new Date("2026-06-09T12:00:00Z");
  const fresh = tempActiveDir();
  writeMarkerWith(fresh, { ticket: "X", session: "s", started: "2026-06-09T11:00:00Z" });
  expect(hasFreshActiveMarker(options(fresh, now))).toBe(true);

  const stale = tempActiveDir();
  writeMarkerWith(stale, { ticket: "X", session: "s", started: "2026-06-09T06:00:00Z" });
  expect(hasFreshActiveMarker(options(stale, now))).toBe(false);
});

test("XOS-364 end-to-end: a push blocked by a stale marker passes once the run heartbeats", () => {
  const now = new Date("2026-06-09T12:00:00Z");
  const command = { tool_name: "Bash", tool_input: { command: "git push origin main" } };

  const staleDir = tempActiveDir();
  writeMarkerWith(staleDir, { ticket: "XOS-415", session: "s", started: "2026-05-17T09:00:00Z" });
  const blocked = processInput(command as never, options(staleDir, now));
  expect(blocked.verdict).toBe("BLOCK");
  expect(blocked.reason).toContain("outside a /ship-feature run");

  const liveDir = tempActiveDir();
  writeMarkerWith(liveDir, {
    ticket: "XOS-364",
    session: "s",
    started: "2026-05-17T09:00:00Z",
    heartbeat: "2026-06-09T11:58:00Z",
  });
  const allowed = processInput(command as never, options(liveDir, now));
  expect(allowed.verdict).toBe("PASS");
  expect(allowed.reason).toContain("fresh /ship-feature active marker");
});

const HANDLER = Bun.fileURLToPath(new URL("./handler.ts", import.meta.url));
const BLOCK_HOME = mkdtempSync(join(tmpdir(), "sfg-exit-contract-"));
mkdirSync(join(BLOCK_HOME, ".ship-feature", "active"), { recursive: true });
const BLOCK_PAYLOAD = {
  tool_name: "Bash",
  tool_input: { command: "git push origin main" },
  cwd: process.cwd(),
};


// XOS-478 exit contract, pinned by SPAWNING the real handler. Asserting the contract from
// inside the test process is what let this sit broken in three gates at once: every suite
// called processInput() and checked the returned verdict, and the verdict was always
// correct. The defect was one line further on, in how the process TERMINATED -- `exit 1` is
// a non-blocking PreToolUse error, so the host discards the deny JSON and runs the tool.
// A unit test of the pure function cannot see that. Only the process can.
test("XOS-478: hook mode exits 0 on BLOCK and still emits the deny JSON", () => {
  const result = Bun.spawnSync([process.execPath, "run", HANDLER], {
    stdin: new TextEncoder().encode(JSON.stringify(BLOCK_PAYLOAD)),
    env: { ...process.env, HOME: BLOCK_HOME },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = new TextDecoder().decode(result.stdout);

  // exit 0 ALONE would be a silent allow, which is strictly worse than the bug. Both halves
  // of the contract have to hold together: the deny must be in stdout AND the code must be 0.
  expect(out).toContain('"permissionDecision":"deny"');
  expect(out).toContain('"verdict":"BLOCK"');
  expect(result.exitCode).toBe(0);
});

test("XOS-478: direct CLI mode still exits 1 on BLOCK, for scripts and tests", () => {
  const result = Bun.spawnSync([process.execPath, "run", HANDLER, JSON.stringify(BLOCK_PAYLOAD)], {
    env: { ...process.env, HOME: BLOCK_HOME },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(1);
});
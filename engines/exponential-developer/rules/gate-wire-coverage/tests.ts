import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const roots: string[] = [];
const plugin = resolve(import.meta.dir, "../..");
const handler = join(import.meta.dir, "handler.ts");
function fixture(names = ["orphan-gate"], hooks = {}, unwired = {}, skill = "") {
  const root = mkdtempSync(join(tmpdir(), "gate-wire-"));
  roots.push(root);
  for (const name of names) {
    mkdirSync(join(root, "rules", name), { recursive: true });
    writeFileSync(join(root, "rules", name, "handler.ts"), "");
    writeFileSync(join(root, "rules", name, "manifest.json"), JSON.stringify({ hook_type: "PreToolUse", hook_target_tools: ["Bash"] }));
  }
  mkdirSync(join(root, "hooks"));
  mkdirSync(join(root, "skills", "nested"), { recursive: true });
  writeFileSync(join(root, "hooks/hooks.json"), JSON.stringify({ hooks }));
  writeFileSync(join(root, "hooks/wire-coverage.json"), JSON.stringify({ _deliberately_unwired: unwired }));
  writeFileSync(join(root, "skills/nested/SKILL.md"), skill);
  return root;
}
function run(root: string) {
  const result = Bun.spawnSync([process.execPath, "run", handler, root]);
  return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}
const wire = (command: string) => ({ PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command, timeout: 15 }] }] });
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test("mutation: unwired handler fails and names the rule with remediation", () => {
  const result = run(fixture());
  expect(result.code).toBe(1);
  expect(result.output).toContain("orphan-gate");
  expect(result.output).toContain("WHAT:");
  expect(result.output).toContain("HOW:");
});
for (const ticket of [undefined, "", "   "]) {
  test(`mutation: missing or empty ticket (${JSON.stringify(ticket)}) fails even with a wire`, () => {
    expect(run(fixture(["orphan-gate"], wire('bun run "${CLAUDE_PLUGIN_ROOT}/rules/orphan-gate/handler.ts"'), { "orphan-gate": { reason: "deferred", ticket } })).code).toBe(1);
  });
}
test("mutation: stale exception fails", () => {
  const result = run(fixture(["live"], wire("bun run ${CLAUDE_PLUGIN_ROOT}/rules/live/handler.ts"), { ghost: { reason: "removed", ticket: "XOS-473" } }));
  expect(result.code).toBe(1);
  expect(result.output).toContain("ghost");
});
test("basename-only wire and call cannot cover another rule", () => {
  expect(run(fixture(["orphan-gate"], wire("bun run handler.ts"), {}, "`bun run handler.ts`" )).code).toBe(1);
});
test("directory substring cannot cover a different rule", () => {
  expect(run(fixture(["gate"], wire("bun run ${CLAUDE_PLUGIN_ROOT}/rules/other-gate/handler.ts"))).code).toBe(1);
});
test("documented invocation covers a handler, a prose mention does not", () => {
  expect(run(fixture(["called"], {}, {}, '```bash\nbun run "${CLAUDE_PLUGIN_ROOT}/rules/called/handler.ts"\n```')).code).toBe(0);
  expect(run(fixture(["mentioned"], {}, {}, "See rules/mentioned/handler.ts for future activation.")).code).toBe(1);
});
test("ticketed exception covers a handler", () => {
  expect(run(fixture(["deferred"], {}, { deferred: { reason: "human gated", ticket: "XOS-473" } })).code).toBe(0);
});
test("fixture copied from current real tree passes; a newly added handler fails", () => {
  const root = fixture([]);
  for (const dir of ["rules", "hooks", "skills"]) cpSync(join(plugin, dir), join(root, dir), { recursive: true });
  expect(run(root).code).toBe(0);
  mkdirSync(join(root, "rules", "seeded-unwired-gate"));
  writeFileSync(join(root, "rules/seeded-unwired-gate/handler.ts"), "");
  const result = run(root);
  console.log(result.output.trim());
  console.log(`Seeded mutation exit: ${result.code}`);
  expect(result.code).toBe(1);
  expect(result.output).toContain("seeded-unwired-gate");
  const real = run(plugin);
  console.log(real.output.trim());
  expect(real.code).toBe(0);
});
test("malformed config fails with remediation", () => {
  const root = fixture();
  writeFileSync(join(root, "hooks/hooks.json"), "{");
  const result = run(root);
  expect(result.code).toBe(1);
  expect(result.output).toContain("HOW:");
});

test("meta-gate is covered by its Stage 5 invocation, not implicitly exempt", () => {
  const root = fixture([]);
  for (const dir of ["rules", "hooks", "skills"]) cpSync(join(plugin, dir), join(root, dir), { recursive: true });
  const skill = join(root, "skills/ship-feature/SKILL.md");
  // The copied skill contains the sole invocation; remove it synchronously.
  const source = readFileSync(skill, "utf8");
  writeFileSync(skill, source.replace('bun run "${CLAUDE_PLUGIN_ROOT}/rules/gate-wire-coverage/handler.ts"', ""));
  const result = run(root);
  expect(result.code).toBe(1);
  expect(result.output).toContain("rules/gate-wire-coverage/handler.ts is unreachable");
});

// XOS-473 review probe: the deferral escape hatch accepted ANY non-empty string, so one
// junk character could silence a rule forever. Found by probing the shipped gate, not by
// reading it — `ticket: "x"` passed.
test("mutation: junk ticket value does not satisfy a deferral", () => {
  const result = run(fixture(["deferred"], {}, { deferred: { reason: "r", ticket: "x" } }));
  expect(result.code).toBe(1);
  expect(result.output).toContain("no valid ticket reference");
});
test("mutation: whitespace-only and non-string tickets do not satisfy a deferral", () => {
  expect(run(fixture(["a"], {}, { a: { reason: "r", ticket: "   " } })).code).toBe(1);
  expect(run(fixture(["b"], {}, { b: { reason: "r", ticket: 473 } })).code).toBe(1);
  expect(run(fixture(["c"], {}, { c: { reason: "r" } })).code).toBe(1);
});
test("ticket matching is tracker-agnostic and tolerates multi-ticket values", () => {
  // This plugin ships to users who do not use our tracker, so the shape must not be XOS-only.
  for (const ticket of ["XOS-376", "JIRA-12", "GH-7", "XOS-376 / XOS-364", "ABC-1,DEF-2"]) {
    expect(run(fixture(["d"], {}, { d: { reason: "r", ticket } })).code).toBe(0);
  }
  // ...but a bare word or a number alone is still not a reference.
  for (const ticket of ["TODO", "later", "-5", "XOS-"]) {
    expect(run(fixture(["d"], {}, { d: { reason: "r", ticket } })).code).toBe(1);
  }
});

function rejected(label: string, root: string, name = "x") {
  const result = run(root);
  console.log(label + " => EXIT " + result.code + "\n" + result.output.trim());
  expect(result.code).toBe(1);
  expect(result.output).toContain(name);
}
for (const command of ["echo rules/x/handler.ts", "true # rules/x/handler.ts"]) {
  test("mutation: non-executing " + command, () => rejected(command, fixture(["x"], wire(command))));
}
test('mutation: bogus event "PreTooluse"', () => {
  rejected('"PreTooluse"', fixture(["x"], { PreTooluse: wire("bun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts").PreToolUse }));
});
test('mutation: ticket "junk A-1"', () => {
  rejected('ticket: "junk A-1"', fixture(["x"], {}, { x: { reason: "deferred", ticket: "junk A-1" } }));
});
test("mutation: HTML-commented invocation", () => {
  rejected("HTML comment", fixture(["x"], {}, {}, '<!-- bun run "${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts" -->'));
});
for (const text of [
  '```bash\n# bun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts\n```',
  'Do not run `bun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts` (negative example).',
  'You could consider `bun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts` later.',
  '```bash\n<!-- bun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts -->\n```',
]) {
  test("mutation: disabled/advisory invocation " + text, () => rejected("disabled/advisory", fixture(["x"], {}, {}, text)));
}
test("mutation: exceptions in host configuration", () => {
  const root = fixture(["x"], wire("bun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts"));
  writeFileSync(join(root, "hooks/hooks.json"), JSON.stringify({ hooks: wire("bun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts"), _deliberately_unwired: {} }));
  rejected("host metadata", root);
});
test("missing exceptions file means no exceptions", () => {
  const root = fixture(["x"], wire("bun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts"));
  rmSync(join(root, "hooks/wire-coverage.json"));
  expect(run(root).code).toBe(0);
  writeFileSync(join(root, "hooks/hooks.json"), JSON.stringify({ hooks: {} }));
  rejected("missing file cannot defer x", root);
});
for (const reason of [undefined, "", "   "]) {
  test("mutation: missing/empty reason " + JSON.stringify(reason), () => {
    rejected("reason: " + JSON.stringify(reason), fixture(["x"], {}, { x: { ticket: "A-1", reason } }));
  });
}
for (const called of [false, true]) {
  test("mutation: redundant exception " + (called ? "call" : "hook"), () => {
    rejected("redundant exception", fixture(["x"], called ? {} : wire("bun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts"), { x: { reason: "deferred", ticket: "A-1" } }, called ? '```bash\nbun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts\n```' : ''));
  });
}
test("real deferrals belong to their follow-up tickets", () => {
  const entries = JSON.parse(readFileSync(join(plugin, "hooks/wire-coverage.json"), "utf8"))._deliberately_unwired;
  expect(entries["cost-routing-gate"].ticket).toBe("XOS-477");
  expect(entries["design-review-gate"].ticket).toBe("XOS-477");
  expect(entries["ship-feature-gate"].ticket).toBe("XOS-376 / XOS-364");
});
test("hook shim skips absent Bun and preserves Bun stdin and failure status", () => {
  const root = fixture(["x"]);
  const shim = join(plugin, "hooks/scripts/worktree-isolation.sh");
  const env = { PATH: root, HOME: root, CLAUDE_PLUGIN_ROOT: plugin };
  const absent = Bun.spawnSync(["/bin/sh", shim], { env });
  console.log("Bun absent => EXIT " + absent.exitCode);
  expect(absent.exitCode).toBe(0);
  expect(absent.stderr.toString()).toBe("");
  writeFileSync(join(root, "bun"), '#!/bin/sh\n[ "$1" = run ] || exit 9\ncase "$2" in */rules/sdlc-worktree-isolation/handler.ts) ;; *) exit 9;; esac\nread -r input\nprintf "%s" "$input"\nexit 1\n', { mode: 0o755 });
  const present = Bun.spawnSync(["/bin/sh", shim], { env, stdin: Buffer.from("seeded failure\n") });
  console.log("Bun handler failure => EXIT " + present.exitCode);
  expect(present.exitCode).toBe(1);
  expect(present.stdout.toString()).toBe("seeded failure");
});
test("mutation: disabled shim body cannot cover a handler", () => {
  const root = fixture(["x"], wire('sh "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/test.sh"'));
  mkdirSync(join(root, "hooks/scripts"));
  writeFileSync(join(root, "hooks/scripts/test.sh"), '#!/bin/sh\nexit 0\nbun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts\n');
  rejected("disabled shim", root);
});

for (const prefix of ["Negative example:", "Do not run:", "### Anti-pattern"]) {
  test("mutation: fenced " + prefix, () => rejected(prefix, fixture(["x"], {}, {}, prefix + '\n\n```bash\nbun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts\n```')));
}
test("mutation: unclosed HTML comment", () => {
  rejected("unclosed HTML comment", fixture(["x"], {}, {}, '<!--\n```bash\nbun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts\n```'));
});

for (const suffix of [" && true", " || exit 0", " < /nonexistent"]) {
  for (const shim of [false, true]) {
    test(`FIX 3 mutation: ${shim ? "shim" : "direct"}${suffix}`, () => {
      const root = fixture(["x"], wire(shim ? 'sh "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/test.sh"' : "bun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts" + suffix));
      if (shim) {
        cpSync(join(plugin, "hooks/scripts"), join(root, "hooks/scripts"), { recursive: true });
        const source = readFileSync(join(plugin, "hooks/scripts/worktree-isolation.sh"), "utf8").replace("rules/sdlc-worktree-isolation/handler.ts", "rules/x/handler.ts").trimEnd();
        writeFileSync(join(root, "hooks/scripts/test.sh"), source + suffix + "\n");
      }
      rejected(`FIX 3 ${shim ? "shim" : "direct"}${suffix}`, root);
    });
  }
}
for (const command of ["sh ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts", "bash ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts", "node ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts", "bun run '${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts'"]) {
  test("FIX 3 mutation: " + command, () => rejected("FIX 3 " + command, fixture(["x"], wire(command))));
}
for (const matcher of ["NonexistentTool", "Bsh", "Write", "Bash|Edit", ".*", ""]) {
  test("FIX 4 mutation: " + matcher, () => {
    const hooks = wire("bun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts");
    hooks.PreToolUse[0].matcher = matcher;
    rejected("FIX 4 matcher " + matcher, fixture(["x"], hooks));
  });
}
test("FIX 4 mutation: missing manifest fails", () => {
  const root = fixture(["x"], wire("bun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts"));
  rmSync(join(root, "rules/x/manifest.json"));
  rejected("FIX 4 missing manifest", root);
});
for (const file of ["README.md", "notes.md"]) {
  test("FIX 5 mutation: " + file, () => {
    const root = fixture(["x"]);
    writeFileSync(join(root, "skills/nested", file), "```bash\nbun run ${CLAUDE_PLUGIN_ROOT}/rules/x/handler.ts\n```");
    rejected("FIX 5 " + file, root);
  });
}
test("FIX 1: env -i minimal PATH with real HOME blocks a seeded shared checkout", () => {
  const root = fixture([]);
  cpSync(join(plugin, "hooks"), join(root, "hooks"), { recursive: true });
  cpSync(join(plugin, "rules/sdlc-worktree-isolation"), join(root, "rules/sdlc-worktree-isolation"), { recursive: true });
  const repo = join(root, "shared");
  mkdirSync(repo);
  expect(Bun.spawnSync(["/usr/bin/git", "init", repo]).exitCode).toBe(0);
  const manifest = join(root, "rules/sdlc-worktree-isolation/manifest.json");
  const data = JSON.parse(readFileSync(manifest, "utf8"));
  data.shared_repos = [repo];
  writeFileSync(manifest, JSON.stringify(data));
  const result = Bun.spawnSync(["/usr/bin/env", "-i", "PATH=/usr/bin:/bin", `HOME=${process.env.HOME}`, `CLAUDE_PLUGIN_ROOT=${root}`, "/bin/sh", join(root, "hooks/scripts/worktree-isolation.sh")], {
    stdin: Buffer.from(JSON.stringify({ tool_name: "Bash", tool_input: { command: "git add ." }, cwd: repo }))
  });
  console.log(`FIX 1 env -i PATH=/usr/bin:/bin HOME=<real home> => EXIT ${result.exitCode}\n${result.stdout.toString().trim()}`);
  // XOS-478: this originally asserted exitCode 1 as proof of blocking. Exit 1 is the
  // NON-blocking PreToolUse code, so the test 'proving' the fix encoded the very bug
  // it existed to catch. The host honours deny JSON on exit 0, or stderr on exit 2.
  expect(result.exitCode).toBe(0);
  const payload = JSON.parse(result.stdout.toString());
  expect(Object.keys(payload).sort()).toEqual(["hookSpecificOutput", "systemMessage"]);
  expect(payload.hookSpecificOutput?.permissionDecision).toBe("deny");
});
test("FIX 2: absent Bun warns at SessionStart only", () => {
  const root = fixture([]);
  const env = { HOME: root, PATH: root, CLAUDE_PLUGIN_ROOT: plugin };
  const start = Bun.spawnSync(["/bin/sh", join(plugin, "hooks/scripts/session-start.sh")], { env });
  console.log(`FIX 2 SessionStart => EXIT ${start.exitCode}\n${start.stdout.toString().trim()}`);
  expect(start.exitCode).toBe(0);
  expect(start.stdout.toString().trim().split("\n")).toHaveLength(1);
  expect(start.stdout.toString()).toContain("protection is OFF");
  expect(start.stdout.toString()).toContain("Install Bun");
  const call = Bun.spawnSync(["/bin/sh", join(plugin, "hooks/scripts/worktree-isolation.sh")], { env });
  expect(call.exitCode).toBe(0);
  expect(call.stdout.length + call.stderr.length).toBe(0);
  const hooks = JSON.parse(readFileSync(join(plugin, "hooks/hooks.json"), "utf8")).hooks;
  expect(hooks.SessionStart).toHaveLength(1);
  expect(hooks.SessionStart[0].matcher).toBe("startup|resume|clear");
  for (const event of ["startup", "resume", "clear"]) {
    expect(new RegExp("^(?:" + hooks.SessionStart[0].matcher + ")$").test(event)).toBe(true);
  }
  expect(hooks.SessionStart[0].hooks[0].command).toBe('sh "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/session-start.sh"');
});
test("resolver uses BUN_INSTALL before HOME and PATH", () => {
  const root = fixture([]);
  for (const dir of ["install/bin", ".bun/bin", "path"]) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, "bun"), '#!/bin/sh\nprintf "%s" "' + dir + '"\nexit 1\n', { mode: 0o755 });
  }
  const result = Bun.spawnSync(["/bin/sh", join(plugin, "hooks/scripts/worktree-isolation.sh")], { env: { HOME: root, BUN_INSTALL: join(root, "install"), PATH: join(root, "path"), CLAUDE_PLUGIN_ROOT: plugin } });
  expect(result.exitCode).toBe(1);
  expect(result.stdout.toString()).toBe("install/bin");
});
test("mutation: modified resolver cannot establish shim coverage", () => {
  const root = fixture(["sdlc-worktree-isolation"], wire('sh "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/worktree-isolation.sh"'));
  cpSync(join(plugin, "hooks/scripts"), join(root, "hooks/scripts"), { recursive: true });
  writeFileSync(join(root, "hooks/scripts/resolve-bun.sh"), "exit 0\n");
  rejected("modified resolver", root, "sdlc-worktree-isolation");
});

test("round 5 mutation: bare relative handler wire exits 1", () => {
  rejected("bare relative handler wire", fixture(["x"], wire("bun run rules/x/handler.ts")));
});
test("round 5: absolute handler wire covers the exact plugin handler", () => {
  const root = fixture(["x"]);
  writeFileSync(join(root, "hooks/hooks.json"), JSON.stringify({ hooks: wire('bun run "' + join(root, "rules/x/handler.ts") + '"') }));
  expect(run(root).code).toBe(0);
});

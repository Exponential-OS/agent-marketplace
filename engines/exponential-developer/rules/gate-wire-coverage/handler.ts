#!/usr/bin/env bun
/** XOS-473: every shipped rule needs a hook, documented invocation, or ticketed deferral. */
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve, isAbsolute, relative } from "node:path";

export const PLUGIN_ROOT = resolve(import.meta.dir, "../..");
// A deferral is the gate's only escape hatch, so the ticket must look like a ticket.
// Any non-empty string would let a rule be silenced forever with one junk character.
// Tracker-agnostic on purpose (XOS-473, JIRA-12, GH-7 all pass): this ships to users
// who do not use our tracker.
const TICKET_REF = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const ticketed = (entry: unknown): boolean =>
  object(entry) && typeof entry.ticket === "string" &&
  entry.ticket.split(/[\s,/]+/).filter(Boolean).length > 0 &&
  entry.ticket.split(/[\s,/]+/).filter(Boolean).every((part) => TICKET_REF.test(part));
const reasoned = (entry: unknown): boolean =>
  object(entry) && typeof entry.reason === "string" && entry.reason.trim().length > 0;

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// Conservative supported event vocabulary: unknown events never establish coverage.
const EVENTS = new Set(["SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest", "Notification", "Stop", "SubagentStart", "SubagentStop", "PreCompact", "TeammateIdle", "TaskCompleted", "ConfigChange", "WorktreeCreate", "WorktreeRemove"]);

function fencedCommands(markdown: string): string[] {
  const lines = markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, "").split(/\r?\n/);
  let fence = "";
  let context = "";
  let heading = "";
  const commands: string[] = [];
  for (const line of lines) {
    const opening = line.match(/^\s*(`{3,}|~{3,})([^\s]*)\s*$/);
    if (opening) {
      if (!fence) {
        const illustrative = /negative example|anti-pattern|do not (?:run|execute)|advisory|disabled/i.test(heading + " " + context);
        fence = !illustrative && ["", "bash", "sh", "shell"].includes(opening[2]) ? opening[1] : "disabled:" + opening[1];
      }
      else if (opening[1] === fence.replace("disabled:", "")) fence = "";
      continue;
    }
    if (fence && !fence.startsWith("disabled:")) commands.push(line);
    if (!fence && line.trim()) {
      context = line;
      if (/^\s*#/.test(line)) heading = line;
    }
  }
  return commands;
}

// Deliberately narrow grammar: literal arguments only; no operators, redirects or extra expansions.
// Resolver digest pins the reviewed shell control flow, not an arbitrary sourced script.
const RESOLVER_SHA256 = "eebb536554d458761d7d8be123090637b5760d870b056e0f6e35a5ab9d41885f";
function executes(command: string, path: string, root: string, allowShim = true): boolean {
  const match = command.trim().match(/^(?:exec\s+)?(?:[\w./-]+\/)?(bun|bash|sh)\s+(?:(run)\s+)?(?:"([^"\n]+)"|'([^'\n]+)'|([^\s"']+))((?:\s+[^\n]*)?)$/);
  if (!match) return false;
  // Remaining arguments must be literal words or quoted literals, never shell syntax.
  if (!/^(?:\s+(?:[A-Za-z0-9_./:@%+=,-]+|'[^'\n]*'|"[^"$`\\\n]*"))*$/.test(match[6])) return false;
  const target = match[3] ?? match[4] ?? match[5];
  if (match[4] && target.includes("$")) return false;
  const qualified = target.startsWith("${CLAUDE_PLUGIN_ROOT}/");
  if (!qualified && !isAbsolute(target)) return false;
  const local = qualified ? target.slice("${CLAUDE_PLUGIN_ROOT}/".length) : relative(root, target);
  if (local === path) return match[1] === "bun";
  if (!allowShim || match[6].trim() || match[2] || !["bash", "sh"].includes(match[1]) || !/^hooks\/scripts\/[\w-]+\.sh$/.test(local)) return false;
  const shimPath = join(root, local);
  const resolverPath = join(root, "hooks/scripts/resolve-bun.sh");
  if (!existsSync(shimPath) || !existsSync(resolverPath)) return false;
  if (createHash("sha256").update(readFileSync(resolverPath)).digest("hex") !== RESOLVER_SHA256) return false;
  const body = readFileSync(shimPath, "utf8").split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
  return body.length === 3 &&
    body[0] === '. "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/resolve-bun.sh"' &&
    body[1] === '[ -n "$BUN_BIN" ] || exit 0' &&
    body[2] === `exec "$BUN_BIN" run "\${CLAUDE_PLUGIN_ROOT}/${path}"`;
}

export function checkCoverage(root = PLUGIN_ROOT): string[] {
  const config = JSON.parse(readFileSync(join(root, "hooks/hooks.json"), "utf8"));
  if (!object(config) || !object(config.hooks)) throw new Error("hooks/hooks.json must contain a hooks object");
  const metadataPath = join(root, "hooks/wire-coverage.json");
  const metadata = existsSync(metadataPath) ? JSON.parse(readFileSync(metadataPath, "utf8")) : {};
  if (!object(metadata)) throw new Error("hooks/wire-coverage.json must be an object");
  const exceptions = metadata._deliberately_unwired ?? {};
  if (!object(exceptions)) throw new Error("_deliberately_unwired must be an object");
  const rules = [...new Bun.Glob("rules/*/handler.ts").scanSync({ cwd: root, onlyFiles: true })]
    .map(path => path.split("/")[1]).sort();
  if (!rules.length) throw new Error("no rules/*/handler.ts discovered; check the plugin root");
  const errors: string[] = [];
  for (const key of Object.keys(config)) {
    if (!["description", "hooks"].includes(key)) errors.push(`WHAT: unsupported hooks/hooks.json key ${key}; affected rules: ${rules.join(", ")}.\nHOW: move coverage metadata to hooks/wire-coverage.json.`);
  }
  const commands: { command: string; event: string; matcher: unknown }[] = [];
  for (const [event, groups] of Object.entries(config.hooks)) {
    if (!EVENTS.has(event)) {
      errors.push(`WHAT: unknown hook event ${event}; affected rules: ${rules.join(", ")}.\nHOW: use an exact supported hook event name, such as PreToolUse.`);
      continue;
    }
    if (!Array.isArray(groups)) throw new Error("hook events must contain arrays of matcher groups");
    for (const group of groups) {
      if (!object(group) || !Array.isArray(group.hooks)) throw new Error("matcher groups must contain hooks arrays");
      for (const hook of group.hooks) {
        if (!object(hook)) throw new Error("hook must be an object");
        if (hook.type === "command") {
          if (typeof hook.command !== "string") throw new Error("command hook must have a command string");
          commands.push({ command: hook.command, event, matcher: group.matcher });
        }
      }
    }
  }
  const calls = [...new Bun.Glob("skills/**/SKILL.md").scanSync({ cwd: root, onlyFiles: true })]
    .flatMap(path => fencedCommands(readFileSync(join(root, path), "utf8")));
  for (const [name, entry] of Object.entries(exceptions)) {
    if (!rules.includes(name)) errors.push(`WHAT: stale _deliberately_unwired entry names nonexistent rule ${name}.\nHOW: remove the stale entry or restore rules/${name}/handler.ts.`);
    if (!reasoned(entry)) errors.push(`WHAT: exception ${name} has no non-empty reason.\nHOW: explain the deferral in hooks/wire-coverage.json or remove it and wire the rule.`);
    if (!ticketed(entry)) {
      errors.push(`WHAT: _deliberately_unwired entry ${name} has no valid ticket reference.\nHOW: set ticket to a real reference like "XOS-376" (any non-empty string would silence this rule forever), or remove the exception and wire/call the rule.`);
    }
  }
  for (const name of rules) {
    const path = `rules/${name}/handler.ts`;
    const manifestPath = join(root, `rules/${name}/manifest.json`);
    const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : {};
    const hooked = commands.some(({ command, event, matcher }) => {
      if (!executes(command, path, root)) return false;
      const supported = manifest.hook_target_tools;
      // Exact tool names or a union only; regex/wildcard matching is not proven here.
      const tools = typeof matcher === "string" ? matcher.split("|") : [];
      const valid = event === manifest.hook_type && Array.isArray(supported) &&
        tools.length > 0 && tools.every(tool => /^[A-Za-z][A-Za-z0-9_]*$/.test(tool) && supported.includes(tool));
      if (!valid) errors.push(`WHAT: invalid event/matcher for ${name}: ${event}/${String(matcher)}.\nHOW: match the rule manifest hook_type and hook_target_tools using exact names or a | union.`);
      return valid;
    });
    const called = calls.some(command => executes(command, path, root, false));
    const entry = exceptions[name];
    const deferred = ticketed(entry) && reasoned(entry);
    if (entry !== undefined && (hooked || called)) errors.push(`WHAT: redundant exception for already reachable rule ${name}.\nHOW: remove _deliberately_unwired.${name} from hooks/wire-coverage.json.`);
    if (!hooked && !called && !deferred) errors.push(`WHAT: rules/${name}/handler.ts is unreachable (no hook, documented call, or ticketed deferral).\nHOW: wire ${name} in hooks/hooks.json, invoke rules/${name}/handler.ts from skills/**/SKILL.md, or add _deliberately_unwired.${name} in hooks/wire-coverage.json with a real ticket reference and non-empty reason.`);
  }
  return errors;
}

export function runCoverage(root = PLUGIN_ROOT): number {
  try {
    const errors = checkCoverage(root);
    if (errors.length) { console.error(errors.join("\n")); return 1; }
    console.log("PASS: every rules/*/handler.ts has a hook, documented call, or ticketed deferral.");
    return 0;
  } catch (error) {
    console.error(`WHAT: gate-wire-coverage could not inspect the plugin: ${error instanceof Error ? error.message : String(error)}.\nHOW: restore valid hooks/hooks.json, skills/**/SKILL.md, and rules/*/handler.ts under the plugin root, then rerun the gate.`);
    return 1;
  }
}
if (import.meta.main) process.exitCode = runCoverage(process.argv[2] ? resolve(process.argv[2]) : PLUGIN_ROOT);

// Loop 2 feeder: draft a reply for each unreplied comment, put it through a cross-family jury, and hand it to the
// owner as pending-owner-decision. This file NEVER sets owner_approved: approval comes only from approve.ts (the owner).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { assertNotTest, fail, headlessJson, loopPaths, readJsonl, appendJsonl } from "./core";
import { sha, type Comment, type Draft, type Mention } from "./comments";

export type Family = "openai" | "google";
export type JuryRunner = (family: Family, prompt: string) => Promise<string>;
export type DraftRunner = (prompt: string) => Promise<Record<string, unknown>>;

const run = (cmd: string, args: string[]) => {
  assertNotTest(cmd);
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 300_000, stdio: ["ignore", "pipe", "pipe"] }); // stdin closed: codex exec hangs on an open stdin
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} exit ${r.status}: ${r.stderr.slice(0, 160)}`);
  return r.stdout;
};
/** Default jury: Claude drafts, so judges are OTHER families: OpenAI via codex, Google via agy. */
export const defaultJury: JuryRunner = async (family, prompt) => (family === "openai" ? run("codex", ["exec", prompt]) : run("agy", ["-p", prompt]));
const defaultDraft: DraftRunner = (prompt) => headlessJson(prompt, "Read");

export const FAMILIES: Family[] = ["openai", "google"];

export function juryPrompt(c: Comment, text: string) {
  return `You are a strict reviewer of a public LinkedIn-style reply. Comment: <<<${c.text ?? ""}>>> Proposed reply: <<<${text}>>>. Fail it if it is off-topic, flattering filler, factually risky, leaks private information, contains em-dashes, or sounds like AI slop. Answer with the first line exactly PASS or FAIL, then one sentence why.`;
}

export async function runJury(c: Comment, text: string, jury: JuryRunner = defaultJury): Promise<{ verdict: "pass" | "fail"; families: string[] }> {
  const verdicts: { family: Family; pass: boolean }[] = [];
  for (const f of FAMILIES) {
    try { verdicts.push({ family: f, pass: /^\s*PASS\b/i.test(await jury(f, juryPrompt(c, text))) }); } catch { /* a family that errors counts as no vote, so min-families fails closed */ }
  }
  const pass = verdicts.length >= 2 && verdicts.every((v) => v.pass);
  return { verdict: pass ? "pass" : "fail", families: verdicts.map((v) => v.family) };
}

export function draftPrompt(c: Comment) {
  return `Write a reply to this comment on the operator's post. Warm, specific, 1-3 sentences, plain text, no em-dashes, no flattery filler, no hashtags. Comment by ${c.author_handle ?? "the commenter"}: <<<${c.text ?? ""}>>>. If (and only if) you mention a person by name use the form @[Full Name] and list them in "mentions" with their linkedin.com/in/ or /company/ URL; otherwise no @ at all. Output ONLY JSON {"text":"","mentions":[{"name":"","url":""}]}.`;
}

/** Returns a Draft with jury attached and NO owner approval. */
export function makeDrafter(deps: { draft?: DraftRunner; jury?: JuryRunner } = {}) {
  return async (c: Comment): Promise<Draft | undefined> => {
    const out = await (deps.draft ?? defaultDraft)(draftPrompt(c));
    if (typeof out.text !== "string" || !out.text.trim()) throw fail("drafter returned no text", "schema");
    const text = out.text.trim(); const mentions = (Array.isArray(out.mentions) ? out.mentions : []) as Mention[];
    const jury = await runJury(c, text, deps.jury);
    return { surface: c.surface, comment_id: c.comment_id, text, mentions, jury, owner_approved: false };
  };
}

/** Owner approval: appends a NEW line (newest wins) approving the EXACT text. An edit re-runs the jury first; a failed jury writes nothing. */
export async function approve(workspace: string, surface: string, commentId: string, opts: { text?: string; jury?: JuryRunner; stateDir?: string } = {}): Promise<{ ok: boolean; reason?: string; text_sha?: string }> {
  const p = loopPaths(workspace, "comments", opts.stateDir);
  const file = join(p.out, "drafts.jsonl");
  const cur = readJsonl(file).filter((d) => d.surface === surface && d.comment_id === commentId).pop() as unknown as Draft | undefined;
  if (!cur) return { ok: false, reason: "no_draft_for_comment" };
  const text = (opts.text ?? cur.text).trim();
  let jury = cur.jury;
  if (opts.text !== undefined && text !== cur.text) {
    const seen = readJsonl(join(p.out, "comments-seen.jsonl")).filter((c) => c.surface === surface && c.comment_id === commentId).pop() as unknown as Comment | undefined;
    jury = await runJury(seen ?? ({ surface, comment_id: commentId, post_url: "", replied: false } as Comment), text, opts.jury);
    if (jury.verdict !== "pass") return { ok: false, reason: "jury_failed_on_edited_text" };
  }
  mkdirSync(p.out, { recursive: true });
  appendJsonl(file, [{ ...cur, text, jury, owner_approved: true, approved_text_sha: sha(text), approved_at: new Date().toISOString() }]);
  return { ok: true, text_sha: sha(text) };
}

if (import.meta.main) {
  const a = process.argv.slice(2); const get = (k: string) => { const i = a.indexOf(`--${k}`); return i >= 0 ? a[i + 1] : undefined; };
  const ws = get("workspace") ?? process.env.BAE_WORKSPACE ?? process.cwd();
  const [surface, id] = [get("surface"), get("comment")];
  if (!surface || !id) { console.error("usage: approve.ts --surface <s> --comment <id> [--text <edited>] [--workspace <w>]. FIX: pass both flags"); process.exit(2); }
  const r = await approve(ws, surface, id, { text: get("text") });
  console.log(JSON.stringify(r)); process.exit(r.ok ? 0 : 1);
}

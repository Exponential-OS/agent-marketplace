// LIVE executors for Loops 2 and 3 (like/support, reply, fresh-state read, invite, credits read).
// They run only when BAE_LOOP_LIVE=1 (core.isLive). Every call goes through an injectable Runner so tests use mocks;
// the default Runner is a headless Claude session restricted to ONE route's tools.
// Routing order: composio -> linkedin-community -> ligosocial -> browser (last).
// Capability table below is explicit: a route known NOT to expose an action is skipped with a recorded
// `tool_unavailable` metric instead of being called (linkedin-community is a read/scrape MCP: verified 2026-12-22, 27 tools,
// none for comment like/reply, company admin listing, invite-to-follow or invite credits).
import { createHash } from "node:crypto";
import { HaltError, ROUTE_ORDER, classify, fail, headlessJson, recordFailure, type LoopPaths, type Route } from "./core";
import type { Comment, Draft, Executor } from "./comments";
import { PROFILE_TOOLS, PROFILE_USERNAME, parseProfile, profilePrompt, type ProfilePage } from "./company-profile";
import { assertFree, type Candidate, type InviteExecutor, type Page } from "./company-invites";

export type Action = "like" | "reply" | "comment_state" | "discover_pages" | "credits" | "invite";
export type Runner = (prompt: string, allowedTools: string) => Promise<Record<string, unknown>>;

/** Which routes can do which action. composio/ligosocial/browser are attempted and fail loudly if the tool is absent at runtime. */
export const CAPABILITY: Record<Route, Record<Action, boolean>> = {
  composio: { like: true, reply: true, comment_state: true, discover_pages: true, credits: true, invite: true },
  "linkedin-community": { like: false, reply: false, comment_state: false, discover_pages: false, credits: false, invite: false },
  // 0.68.1: LigoSocial CAN list the company pages the operator manages (ligo_list_profiles); the 2026-12-22 dry-run
  // Loop 3 discovered all 3 administered pages via this route. credits/invite stay false: no LigoSocial tool reads
  // invite credits or sends invite-to-follow.
  ligosocial: { like: true, reply: true, comment_state: true, discover_pages: true, credits: false, invite: false },
  browser: { like: true, reply: true, comment_state: true, discover_pages: true, credits: true, invite: true },
};

export const ROUTE_TOOLS: Record<Route, string> = {
  composio: "mcp__composio-connect__COMPOSIO_SEARCH_TOOLS,mcp__composio-connect__COMPOSIO_GET_TOOL_SCHEMAS,mcp__composio-connect__COMPOSIO_MULTI_EXECUTE_TOOL",
  "linkedin-community": "mcp__linkedin-community__*",
  ligosocial: "mcp__ligosocial__*",
  browser: "mcp__chrome-devtools-mcp__*",
};

export const defaultRunner: Runner = (prompt, allowed) => headlessJson(prompt, allowed);

const GUARD = "Use ONLY the tools you were given for this route. If this route cannot do the action, output {\"ok\":false,\"reason\":\"unsupported\"}. Never use a paid product (Outbound, seats, Premium upsell). Output ONLY one JSON object.";

export interface Ctx { p: LoopPaths; runId: string; now: Date; runner?: Runner }

/** Try routes in order; first {ok:true} wins. Unsupported/failed routes are structured failure metrics. */
export async function viaRoutes<T extends Record<string, unknown>>(ctx: Ctx, action: Action, step: string, prompt: (r: Route) => string, check: (r: Record<string, unknown>) => T): Promise<{ route: Route; value: T }> {
  const run = ctx.runner ?? defaultRunner;
  for (const route of ROUTE_ORDER) {
    if (!CAPABILITY[route][action]) { recordFailure(ctx.p, ctx.runId, step, route, `${action} via ${route}`, fail(`route ${route} does not expose ${action}`, "tool_unavailable"), ctx.now); continue; }
    try {
      const out = await run(`${prompt(route)}\n${GUARD}\nrun_id=${ctx.runId}`, ROUTE_TOOLS[route]);
      if (out.ok === false) throw fail(`route ${route}: ${String(out.reason ?? "refused")}`, out.reason === "unsupported" ? "tool_unavailable" : "unknown");
      return { route, value: check(out) };
    } catch (e) {
      if (e instanceof HaltError) throw e;
      recordFailure(ctx.p, ctx.runId, step, route, `${action} via ${route}`, e, ctx.now);
    }
  }
  throw fail(`no route could ${action} (${step})`, "tool_unavailable");
}

const bool = (o: Record<string, unknown>, k: string) => { if (typeof o[k] !== "boolean") throw fail(`response missing boolean '${k}'`, "schema"); return o[k] as boolean; };
const num = (o: Record<string, unknown>, k: string) => { if (typeof o[k] !== "number" || (o[k] as number) < 0) throw fail(`response missing non-negative number '${k}'`, "schema"); return o[k] as number; };
const who = (c: Comment) => `surface=${c.surface} comment_id=${c.comment_id} post_url=${c.post_url}`;

export function liveCommentExecutor(ctx: Ctx): Executor {
  return {
    async like(c) {
      const r = await viaRoutes(ctx, "like", `like:${c.surface}:${c.comment_id}`, (rt) => `Route ${rt}. Like/support exactly ONE comment (${who(c)}). Do nothing else: no reply, no post, no DM. Output {"ok":true,"liked":true}.`, (o) => ({ liked: bool(o, "liked") }));
      if (!r.value.liked) throw fail("like call returned liked=false", "receipt_mismatch");
    },
    async reply(c, d: Draft) {
      const mentions = JSON.stringify(d.mentions ?? []);
      const r = await viaRoutes(ctx, "reply", `reply:${c.surface}:${c.comment_id}`, (rt) => `Route ${rt}. Post EXACTLY this reply text, character for character, under ONE comment (${who(c)}). Text between <<< and >>>: <<<${d.text}>>>. For every @[Name] in the text insert a REAL clickable LinkedIn mention using this resolved list ${mentions}; never post a plain-text @name. If you cannot create a real mention, output {"ok":false,"reason":"mention_unsupported"} and post NOTHING. Output {"ok":true,"posted":true}.`, (o) => ({ posted: bool(o, "posted") }));
      if (!r.value.posted) throw fail("reply call returned posted=false", "receipt_mismatch");
    },
    async state(c) {
      const r = await viaRoutes(ctx, "comment_state", `state:${c.surface}:${c.comment_id}`, (rt) => `Route ${rt}. READ-ONLY fresh read of ONE comment (${who(c)}): did the operator like/support it, and has the operator replied under it? Change nothing. Output {"ok":true,"liked":false,"our_reply":false}.`, (o) => ({ liked: bool(o, "liked"), ourReply: bool(o, "our_reply") }));
      return r.value;
    },
  };
}

export function liveInviteExecutor(ctx: Ctx): InviteExecutor & { discover: (route: Route) => Promise<{ pages: Page[]; meta?: { paid?: boolean; tool?: string } }>; discoverProfile: () => Promise<ProfilePage[]> } {
  return {
    async credits(page) {
      const r = await viaRoutes(ctx, "credits", `credits:${page.company_id}`, (rt) => `Route ${rt}. READ-ONLY: read the FREE monthly invite-to-follow credits remaining right now for LinkedIn company page ${page.company_id} (${page.name}) from the page-admin surface. Change nothing. Output {"ok":true,"credits_remaining":0}.`, (o) => ({ credits_remaining: num(o, "credits_remaining") }));
      return r.value.credits_remaining;
    },
    async invite(page, people: Candidate[]) {
      const r = await viaRoutes(ctx, "invite", `invite:${page.company_id}`, (rt) => `Route ${rt}. Using ONLY the free admin 'invite to follow' credits of company page ${page.company_id} (${page.name}), invite at most ${people.length} of these people (LinkedIn profile URLs): ${JSON.stringify(people.map((x) => x.linkedin))}. Never an Outbound/paid/seat product. Report what you actually invited. Output {"ok":true,"invited":0,"tool":"<tool or UI surface used>","paid":false}.`, (o) => ({ invited: num(o, "invited"), tool: typeof o.tool === "string" ? o.tool : undefined, paid: o.paid === true }));
      assertFree({ paid: r.value.paid, tool: r.value.tool });
      return { invited: r.value.invited, meta: { paid: r.value.paid, tool: r.value.tool } };
    },
    async discoverProfile() {
      return parseProfile(await (ctx.runner ?? defaultRunner)(profilePrompt(PROFILE_USERNAME, ctx.runId), PROFILE_TOOLS));
    },
    async discover(route) {
      const out = await (ctx.runner ?? defaultRunner)(`Route ${route}. READ-ONLY: list EVERY LinkedIn company page the operator administers with free invite-to-follow credits remaining this month. Never invite, post or change anything. ${GUARD} Output {"ok":true,"pages":[{"company_id":"","name":"","slug":"","credits_remaining":0,"monthly_cap":0,"refill_date":""}],"paid":false}. run_id=${ctx.runId}`, ROUTE_TOOLS[route]);
      if (out.ok === false) throw fail(`route ${route}: ${String(out.reason ?? "refused")}`, "tool_unavailable");
      return { pages: out.pages as Page[], meta: { paid: out.paid === true } };
    },
  };
}

/** Discovery honours the capability table too. */
export const discoverCapable = (route: Route) => CAPABILITY[route].discover_pages;
export const textSha = (t: string) => createHash("sha256").update(t).digest("hex").slice(0, 16);
export { classify };

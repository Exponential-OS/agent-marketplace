// Loop 3: Company Follow Invites. Spends the FREE monthly LinkedIn invite-to-follow credits of EVERY company page
// the operator administers, inviting people from network/people to follow those pages.
//
//  - Pages are DISCOVERED at runtime (never a hardcoded page). The result is merged into the existing registry
//    brand-amplification/linkedin-company-invites.json (new pages appended, known pages refreshed, vanished pages
//    marked not_seen_in_discovery and never invited).
//  - Each page's remaining free credits come from a FRESH read right before inviting; the loop invites at most that many.
//  - NEVER paid: a route/tool flagged paid, or whose slug looks like an Outbound/seat/subscription tool, is rejected (paid_blocked).
//    The free linkedin-community MCP is the fallback route after composio.
//  - Receipt per page: credits re-read after inviting must have dropped by the number invited, else HaltError (stop, no next page).
//  - People data stays in network/people: candidates are read from there, invited-ledger holds slug + page id only.
//  - LIVE invites only when BAE_LOOP_LIVE=1; default is dry-run (plan recorded, nothing sent).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { discoverCapable, liveInviteExecutor } from "./live";
import { reconcileProfile, type ProfilePage } from "./company-profile";
import { ROUTE_ORDER, HaltError, skippedStep, acquireLock, appendJsonl, fail, headlessJson, isDue, isLive, loopPaths, markDone, readJsonl, recordFailure, recordReceipt, releaseLock, tryRoutes, writeAtomic, type LoopPaths, type Route } from "./core";

export const NAME = "company-invites";
export const STEP_ID = "invites:all-pages";
export const EVERY_HOURS = 24;
export const MAX_PER_PAGE_PER_RUN = 50;

export interface Page { company_id: string; name: string; slug?: string; credits_remaining?: number; monthly_cap?: number; refill_date?: string; public_url?: string; invite_url?: string }
export interface Candidate { slug: string; linkedin: string }

const PAID = /outbound|seat|paid|premium|subscription|upgrade/i;
export function assertFree(meta: { paid?: boolean; tool?: string } | undefined) {
  if (meta?.paid === true || (meta?.tool && PAID.test(meta.tool))) throw fail(`paid path rejected (${meta?.tool ?? "paid:true"}): invites must use free admin credits only`, "paid_blocked");
}

export const registryPath = (workspace: string) => join(workspace, "brand-amplification", "linkedin-company-invites.json");
/** Merge discovered pages into the registry without losing any existing field. Pure. */
export function mergeRegistry(reg: Record<string, any>, pages: Page[], now: Date): Record<string, any> {
  const out = { ...reg, companies: [...(reg.companies ?? [])] };
  const seen = new Set(pages.map((x) => String(x.company_id)));
  for (const pg of pages) {
    const i = out.companies.findIndex((c: any) => String(c.company_id) === String(pg.company_id));
    const base = i >= 0 ? out.companies[i] : { status: "active", followers: null, total_invited_tracked: 0, discovered_at: now.toISOString() };
    const next = { ...base, company_id: String(pg.company_id), name: pg.name, slug: pg.slug ?? base.slug, public_url: pg.public_url ?? base.public_url, invite_url: pg.invite_url ?? base.invite_url ?? `https://www.linkedin.com/company/${pg.company_id}/admin/dashboard/?invite=true`, credits_remaining: typeof pg.credits_remaining === "number" ? pg.credits_remaining : base.credits_remaining, monthly_cap_observed: pg.monthly_cap ?? base.monthly_cap_observed, refill_date: pg.refill_date ?? base.refill_date, last_checked_at: now.toISOString() };
    if (next.status === "not_seen_in_discovery") next.status = "active";
    if (i >= 0) out.companies[i] = next; else out.companies.push(next);
  }
  out.companies = out.companies.map((c: any) => (seen.has(String(c.company_id)) || c.status === "excluded" ? c : { ...c, status: "not_seen_in_discovery" }));
  out.updated_at = now.toISOString();
  return out;
}

/** Candidate people: network/people files with a linkedin profile, not already invited to this page. */
export function candidatesFor(workspace: string, invited: Set<string>, companyId: string): Candidate[] {
  const dir = join(workspace, "network", "people"); if (!existsSync(dir)) return [];
  const out: Candidate[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const slug = f.replace(/\.json$/, "");
    try { const d = JSON.parse(readFileSync(join(dir, f), "utf8")); const li = typeof d.linkedin === "string" ? d.linkedin : ""; if (/linkedin\.com\/in\//i.test(li) && !invited.has(`${companyId}:${slug}`)) out.push({ slug, linkedin: li }); } catch { /* unreadable person file: skip, not our data to fix */ }
  }
  return out;
}

export interface InviteExecutor {
  invite(page: Page, people: Candidate[]): Promise<{ invited: number; meta?: { paid?: boolean; tool?: string } }>;
  credits(page: Page): Promise<number>; // FRESH read
}
export interface Deps { profile?: () => Promise<ProfilePage[]>; discover?: (route: Route, runId: string) => Promise<{ pages: Page[]; meta?: { paid?: boolean; tool?: string } }>; executor?: InviteExecutor; now?: Date; live?: boolean }

const defaultDiscover: NonNullable<Deps["discover"]> = async (route, runId) => headlessJson(`You are the BAE company-page discoverer (READ-ONLY). Route: ${route}. List EVERY LinkedIn company page the operator administers, with the free invite-to-follow credits remaining this month. Use only free tools; never an Outbound or paid seat. NEVER post, invite, DM or change anything. Output ONLY JSON {"pages":[{"company_id":"","name":"","slug":"","credits_remaining":0,"monthly_cap":0,"refill_date":""}]}. run_id=${runId}`) as Promise<{ pages: Page[] }>;
export function dryRunInviteExecutor(p: LoopPaths, credits: Map<string, number>): InviteExecutor {
  return {
    async invite(page, people) { appendJsonl(join(p.out, "dry-run-actions.jsonl"), [{ kind: "invite", company_id: page.company_id, would_invite: people.map((x) => x.slug) }]); return { invited: 0 }; },
    async credits(page) { return credits.get(page.company_id) ?? page.credits_remaining ?? 0; },
  };
}

export const due = (p: LoopPaths, now: Date) => isDue(p, STEP_ID, EVERY_HOURS, now);

export async function run(workspace: string, deps: Deps = {}, stateDir?: string) {
  const p = loopPaths(workspace, NAME, stateDir); const now = deps.now ?? new Date(); const live = deps.live ?? isLive();
  if (!acquireLock(p, now)) return [skippedStep("locked")];
  const runId = `${NAME}-${now.toISOString().replace(/[:.]/g, "")}`; const results: Record<string, unknown>[] = [];
  try {
    // 1. PROFILE FIRST: company pages named on the operator's own LinkedIn profile (the working source).
    // Only if the profile read fails do we fall back to admin-list discovery: Composio, then LigoSocial, then the browser.
    // Discovery is read-only, so dry-run uses the same route-restricted discoverer as live (verified 2026-12-29: the old dry-run
    // default asked every route, including ones with no way to list admin pages, and each answered "unsupported").
    const liveEx = live && !deps.executor ? liveInviteExecutor({ p, runId, now }) : undefined;
    const discoverEx = deps.discover ? undefined : (liveEx ?? liveInviteExecutor({ p, runId, now }));
    const profileFn = deps.profile ?? (deps.discover ? undefined : () => discoverEx!.discoverProfile());
    let profile: { ok: true; pages: ProfilePage[] } | { ok: false; error: string } | undefined;
    if (profileFn) {
      try { profile = { ok: true, pages: await profileFn() }; }
      catch (e) { if (e instanceof HaltError) throw e; profile = { ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) }; recordFailure(p, runId, "discover:profile", "linkedin-community", "read company pages from the operator's profile", e, now); }
    }
    let disc: { ok: true; route: Route; value: Page[] } | { ok: false; errors: string[] } | undefined;
    if (!(profile && profile.ok)) {
      const discoverFn = deps.discover ?? ((route: Route) => discoverEx!.discover(route));
      // linkedin-community is the profile route, not an admin-list route: fallback order is composio, ligosocial, browser.
      const routes = ROUTE_ORDER.filter((r) => r !== "linkedin-community" && (!discoverEx || discoverCapable(r)));
      disc = await tryRoutes(p, runId, "discover:pages", "discover administered company pages (profile read unavailable)", now, async (route) => {
        const r = await discoverFn(route, runId);
        assertFree(r.meta);
        if (!Array.isArray(r.pages) || r.pages.length === 0) throw fail("discovery returned no administered pages", "schema");
        for (const pg of r.pages) if (!pg.company_id || typeof pg.credits_remaining !== "number" || pg.credits_remaining < 0) throw fail("page needs company_id and non-negative credits_remaining", "schema");
        return r.pages;
      }, routes);
    }
    const rp = registryPath(workspace);
    if (disc && !disc.ok) {
      // R14.10: discovery failure is loud. Say what the registry still believes, so the alert is actionable, but never invite from it.
      let known = 0;
      try { known = (JSON.parse(readFileSync(rp, "utf8")).companies as unknown[]).length; } catch { /* no registry */ }
      const prof = profile && !profile.ok ? ` | profile: ${profile.error}` : "";
      return [{ step: "discover:pages", ok: false, kind: "discover", landed: 0, registry_known_pages: known, reason: `no route could list administered pages (registry still lists ${known}, unverified): ${disc.errors.join(" | ")}${prof}`.slice(0, 900) }];
    }
    const reg0 = existsSync(rp) ? JSON.parse(readFileSync(rp, "utf8")) : { schema_version: "1.0.0", owner_agent: "bae-background-loop", companies: [] };
    const adminPages = disc && disc.ok ? disc.value : [];
    const merged = disc && disc.ok ? mergeRegistry(reg0, adminPages, now) : reg0; // vanished-page marking only when an admin list actually answered
    const rec = reconcileProfile(merged, new Set(adminPages.map((x) => String(x.company_id))), profile && profile.ok ? profile.pages : null, now);
    writeAtomic(rp, JSON.stringify(rec.registry, null, 2) + "\n");
    const back = JSON.parse(readFileSync(rp, "utf8")); const backIds = new Set((back.companies as any[]).map((c) => String(c.company_id)));
    const adminOk = adminPages.every((x) => backIds.has(String(x.company_id)));
    const profOk = !(profile && profile.ok) || profile.pages.every((pp) => rec.matched.some((m) => m.name === pp.name) || (back.unverified_profile_pages ?? []).some((u: any) => u.name === pp.name));
    const regOk = adminOk && profOk;
    recordReceipt(p, { run_id: runId, step: "registry:merge", route: disc && disc.ok ? disc.route : "profile", pages: adminPages.length + rec.profile_landed, ok: regOk }, now);
    if (!regOk) throw new HaltError("registry merge not confirmed");
    // Unique pages now in the registry (verified companies + flagged unverified profile pages). Overlaps between the profile,
    // the admin list and the registry collapse because the merge keys them; this is the one number the summary should count.
    const landed = (back.companies as unknown[]).length + ((back.unverified_profile_pages ?? []) as unknown[]).length;
    results.push({ step: "discover:pages", ok: true, kind: "discover", route: disc && disc.ok ? disc.route : "profile", landed, receipt_ok: regOk, admin_list_pages: adminPages.length, profile_unavailable_fallback_used: disc && disc.ok && profile && !profile.ok ? profile.error : undefined, eligible_admin_verified: rec.eligible.map((x) => ({ company_id: x.company_id, name: x.name })) });
    if (profile) results.push(profile.ok
      ? { step: "discover:profile", ok: true, kind: "discover", landed: profile.pages.length, landed_counted_in: "discover:pages", receipt_ok: profOk, matched_registry: rec.matched, unverified: (back.unverified_profile_pages ?? []).map((u: any) => ({ name: u.name, company_id: u.company_id, admin_verified: false })), note: "unverified pages are kept and flagged, never planned for invites" }
      : { step: "discover:profile", ok: false, kind: "discover", landed: 0, reason: `profile read failed (registry data NOT used to hide this): ${profile.error}${disc && disc.ok ? `; fell back to ${disc.route}` : ""}` });
    const pagesToInvite = rec.eligible;

    // 2. INVITE per page, bounded by that page's FRESH free credits.
    const ledger = join(p.out, "invited-ledger.jsonl");
    const creditMap = new Map(adminPages.map((x) => [x.company_id, x.credits_remaining as number]));
    const exec = deps.executor ?? liveEx ?? dryRunInviteExecutor(p, creditMap);
    for (const page of pagesToInvite) {
      // Only admin-verified pages are ever planned or invited (pagesToInvite is built from admin evidence; unverified profile pages never reach here).
      if (page.credits_remaining === undefined && !live && !creditMap.has(page.company_id)) { results.push({ step: `invite:${page.company_id}`, kind: "action", ok: true, attempted: 0, confirmed: 0, page: page.name, company_id: page.company_id, planned: 0, reason: "credits_unresolved" }); continue; }
      const before = await exec.credits(page); // fresh, not the discovery snapshot
      const invited = new Set(readJsonl(ledger).map((r) => `${r.company_id}:${r.slug}`));
      const budget = Math.min(before, MAX_PER_PAGE_PER_RUN);
      const people = budget > 0 ? candidatesFor(workspace, invited, page.company_id).slice(0, budget) : [];
      if (!people.length) { results.push({ step: `invite:${page.company_id}`, kind: "action", ok: true, attempted: 0, confirmed: 0, page: page.name, company_id: page.company_id, credits: before, planned: 0, reason: budget <= 0 ? "no_credits" : "no_candidates" }); continue; }
      const res = await exec.invite(page, people);
      assertFree(res.meta);
      if (res.invited > before) throw new HaltError(`invited ${res.invited} exceeds ${before} free credits on ${page.name}`, "forbidden_action");
      if (!live) { recordReceipt(p, { run_id: runId, step: `invite:${page.company_id}`, ok: true, dry_run: true, planned: people.length, credits: before }, now); results.push({ step: `invite:${page.company_id}`, kind: "action", ok: true, attempted: people.length, confirmed: people.length, page: page.name, company_id: page.company_id, credits: before, planned: people.length, dry_run: true }); continue; }
      const after = await exec.credits(page);
      const ok = after <= before - res.invited && res.invited > 0;
      recordReceipt(p, { run_id: runId, step: `invite:${page.company_id}`, ok, invited: res.invited, credits_before: before, credits_after: after }, now);
      if (!ok) { recordFailure(p, runId, `invite:${page.company_id}`, undefined, `invite receipt for ${page.name}`, fail(`credits ${before}->${after} after inviting ${res.invited}`, "receipt_mismatch"), now); throw new HaltError(`no receipt for invites on ${page.name}`); }
      appendJsonl(ledger, people.slice(0, res.invited).map((x) => ({ company_id: page.company_id, slug: x.slug, invited_at: now.toISOString(), run_id: runId })));
      results.push({ step: `invite:${page.company_id}`, kind: "action", ok: true, attempted: res.invited, confirmed: res.invited, page: page.name, company_id: page.company_id, invited: res.invited, credits_after: after });
    }
    markDone(p, STEP_ID, now);
    return results;
  } catch (e) { recordFailure(p, runId, "halt", undefined, "loop halted", e, now); results.push({ step: "halt", ok: false, kind: "halt", halted: String((e as Error).message) }); return results; }
  finally { releaseLock(p); }
}

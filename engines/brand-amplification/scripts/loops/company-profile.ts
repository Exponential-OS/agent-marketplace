// Loop 3 discovery, part 2: company pages named on the operator's OWN LinkedIn profile (experience section).
// Anand, 2026-12-29: "company pages are on my profile." Composio, LigoSocial and the browser cannot list administered
// pages, so the profile is the working source. A profile entry proves the page is NAMED there, not that he ADMINISTERS it,
// so every profile page carries an admin verdict:
//   - verified   = returned by an admin-list route this run, OR a registry page with recorded admin invites (run_history).
//   - unverified = anything else. Kept, flagged, never planned for invites (inviting from a page needs admin access).
// Pure functions only (no I/O) so the rules are testable. Ids and credits are never invented: unknown stays null/undefined.
import { fail } from "./core";
import type { Page } from "./company-invites";

export const PROFILE_USERNAME = "thewhyman";
/** The only tool the profile read may use. Least privilege: the linkedin-community MCP also has send_message, connect, reply. */
export const PROFILE_TOOLS = "mcp__linkedin-community__get_person_profile";

export interface ProfilePage { name: string; role?: string | null; company_id?: string | null; slug?: string | null; public_url?: string | null }
export interface UnverifiedPage { name: string; company_id: string | null; slug: string | null; public_url: string | null; role: string | null; source: "profile"; admin_verified: false; status: "unverified"; profile_username: string; first_seen_at: string; last_seen_at: string; note: string }
export interface Reconciled { registry: Record<string, any>; eligible: Page[]; unverified: UnverifiedPage[]; matched: { name: string; company_id: string; by: "company_id" | "slug" | "name" }[]; profile_landed: number }

export const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const digits = (v: unknown) => (typeof v === "string" || typeof v === "number") && /^\d{3,}$/.test(String(v).trim()) ? String(v).trim() : null;

export const profilePrompt = (username: string, runId: string) =>
  `Route linkedin-community. READ-ONLY. Call get_person_profile ONCE with linkedin_username "${username}" and sections "experience". From the experience section list EVERY distinct company or organization named (own/self-employed companies AND employers). For each give: name exactly as shown, role, company_id ONLY if a linkedin.com/company/<digits> URL for that entry appears in the returned references (else null), slug ONLY if a /company/<slug> URL appears (else null), public_url if shown (else null). NEVER guess or derive an id, never visit any other page, never send, connect, message or change anything. Use ONLY the tool you were given. If the profile cannot be read, output {"ok":false,"reason":"<what failed>"}. Output ONLY one JSON object: {"ok":true,"pages":[{"name":"","role":"","company_id":null,"slug":null,"public_url":null}]}. run_id=${runId}`;

/** Validate the profile read. An unreadable profile or an empty list is a failure (R14.10), never an empty success. */
export function parseProfile(out: Record<string, unknown>): ProfilePage[] {
  if (out.ok === false) throw fail(`profile read failed: ${String(out.reason ?? "refused").slice(0, 200)}`, out.reason === "unsupported" ? "tool_unavailable" : "unknown");
  const pages = out.pages;
  if (!Array.isArray(pages) || pages.length === 0) throw fail(`profile read returned 0 pages${typeof out.error === "string" ? `: ${out.error.slice(0, 200)}` : ""}`, "empty_result");
  const seen = new Set<string>(); const res: ProfilePage[] = [];
  for (const raw of pages as Record<string, unknown>[]) {
    const name = typeof raw?.name === "string" ? raw.name.trim() : "";
    if (!name) throw fail("profile page needs a name", "schema");
    if (seen.has(norm(name))) continue; seen.add(norm(name));
    res.push({ name, role: typeof raw.role === "string" ? raw.role : null, company_id: digits(raw.company_id), slug: typeof raw.slug === "string" && raw.slug ? raw.slug : null, public_url: typeof raw.public_url === "string" && raw.public_url ? raw.public_url : null });
  }
  return res;
}

/** A registry page is admin-evidenced only if invites were actually sent from its admin dashboard (a recorded run). */
export function registryAdminEvidence(reg: Record<string, any>, c: Record<string, any>): string | null {
  if (c.status === "excluded" || c.status === "not_seen_in_discovery") return null;
  const hit = (reg.run_history ?? []).find((r: any) => String(r.company_id) === String(c.company_id) && Number(r.invited) > 0);
  return hit ? `registry run_history ${hit.date ?? hit.timestamp}: invited ${hit.invited} from the admin dashboard${hit.verified ? ` (${String(hit.verified).slice(0, 60)})` : ""}` : null;
}

const addSource = (c: any, s: string) => ({ ...c, discovery_sources: [...new Set([...(c.discovery_sources ?? []), s])] });

/**
 * Fold one run's discovery into the registry. `registry` already has admin-list pages merged (or admin===null when no admin route worked).
 * Never drops a profile page and never overwrites credits.
 */
export function reconcileProfile(reg: Record<string, any>, adminIds: Set<string>, profile: ProfilePage[] | null, now: Date, username = PROFILE_USERNAME): Reconciled {
  const iso = now.toISOString();
  const companies: any[] = (reg.companies ?? []).map((c: any) => ({ ...c }));
  const matched: Reconciled["matched"] = [];
  const unverified: UnverifiedPage[] = []; const prior: any[] = [...(reg.unverified_profile_pages ?? [])];
  for (const pp of profile ?? []) {
    let i = pp.company_id ? companies.findIndex((c) => String(c.company_id) === pp.company_id) : -1; let by: "company_id" | "slug" | "name" = "company_id";
    if (i < 0 && pp.slug) { i = companies.findIndex((c) => c.slug && norm(c.slug) === norm(pp.slug)); by = "slug"; }
    if (i < 0) { i = companies.findIndex((c) => norm(c.name) === norm(pp.name)); by = "name"; }
    if (i >= 0) { companies[i] = { ...addSource(companies[i], "profile"), profile_name: pp.name, profile_match: by, profile_seen_at: iso }; matched.push({ name: pp.name, company_id: String(companies[i].company_id), by }); continue; }
    const key = pp.company_id ? `id:${pp.company_id}` : `name:${norm(pp.name)}`;
    const k = prior.findIndex((u) => (u.company_id ? `id:${u.company_id}` : `name:${norm(u.name)}`) === key);
    const base = k >= 0 ? prior[k] : { first_seen_at: iso };
    const row: UnverifiedPage = { ...base, name: pp.name, company_id: pp.company_id ?? base.company_id ?? null, slug: pp.slug ?? base.slug ?? null, public_url: pp.public_url ?? base.public_url ?? null, role: pp.role ?? base.role ?? null, source: "profile", admin_verified: false, status: "unverified", profile_username: username, first_seen_at: base.first_seen_at, last_seen_at: iso, note: "Named on the operator's LinkedIn profile; admin access NOT confirmed. Never invited from. Confirm manually (company admin dashboard) before treating as administered." };
    if (k >= 0) prior[k] = row; else prior.push(row);
    unverified.push(row);
  }
  // Admin verdict for every registry page, recomputed each run from evidence (never copied forward blindly).
  const out: Record<string, any> = { ...reg, companies, unverified_profile_pages: prior };
  const eligible: Page[] = [];
  out.companies = companies.map((c) => {
    const listed = adminIds.has(String(c.company_id)); const ev = listed ? "admin-list route returned this page this run" : registryAdminEvidence(reg, c);
    const next = { ...c, admin_verified: ev !== null, admin_evidence: ev ?? "no admin evidence: not returned by an admin-list route and no recorded admin invites" };
    if (ev !== null && c.status !== "excluded" && c.status !== "not_seen_in_discovery") eligible.push({ company_id: String(c.company_id), name: c.name, slug: c.slug, credits_remaining: typeof c.credits_remaining === "number" ? c.credits_remaining : undefined, public_url: c.public_url, invite_url: c.invite_url });
    return next;
  });
  if (profile) out.profile_discovery = { username, last_read_at: iso, pages_read: profile.length, matched_registry: matched.length, unverified: unverified.length };
  return { registry: out, eligible, unverified, matched, profile_landed: profile?.length ?? 0 };
}

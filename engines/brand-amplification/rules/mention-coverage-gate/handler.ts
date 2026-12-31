#!/usr/bin/env bun
/**
 * mention-coverage-gate — playbook R5.2, R5.3.
 * Input: { surface, text, named_people:[{name,slug}], mentions:[{name,slug,entity_resolved,handle,type?}],
 *          career_home, tool?, live_mentions_verified?, verified_at? }   (phase "post" for the live check)
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineGate, F, type Finding } from "../../lib/gate-kit";

// Interpretation: which people-file keys carry a verified handle for each surface (spec lists the accepted keys).
const SURFACE_KEYS: Record<string, string[]> = {
  linkedin: ["linkedin", "linkedin_url"], x: ["x", "twitter"], threads: ["threads"], instagram: ["instagram"],
};
const ALL_KEYS = ["linkedin", "linkedin_url", "x", "twitter", "threads", "instagram"];
const normHandle = (h: unknown) => String(h ?? "").trim().toLowerCase().replace(/^@/, "").replace(/\/+$/, "");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function verifiedHandles(file: any, surface: string): string[] {
  const keys = SURFACE_KEYS[surface] ?? ALL_KEYS;
  const vals: unknown[] = [file?.handles?.[surface], ...keys.map((k) => file?.[k]), ...keys.map((k) => file?.handles?.[k])];
  return vals.filter((v) => typeof v === "string" && v.trim()).map(normHandle);
}

export const gate = defineGate({
  slug: "mention-coverage-gate",
  rules: ["R5.2", "R5.3"],
  remediation: "Add every named person as a resolved mention whose handle matches network/people/<slug>.json; never write plain @Name; with LigoSocial create the item with company tags only and add person mentions by editing the live item, then verify them live.",
  run(input, ctx) {
    const out: Finding[] = [];
    const surface = String(input.surface ?? "");
    const text = String(input.text ?? "");
    if (!surface) out.push(F("R5.2", "surface-missing", "surface is required (fail closed)"));
    if (!Array.isArray(input.named_people) || !Array.isArray(input.mentions)) { out.push(F("R5.2", "input-invalid", "named_people[] and mentions[] must be arrays (fail closed)")); return out; }
    const people: any[] = input.named_people;
    const mentions: any[] = input.mentions;
    const home = input.career_home ? String(input.career_home) : "";
    if (people.length && !home) out.push(F("R5.2", "career-home-missing", "career_home is required to verify handles (fail closed)"));
    for (const p of people) {
      const label = p?.name ?? p?.slug ?? "?";
      const m = mentions.find((x) => x && ((p?.slug && x.slug === p.slug) || (p?.name && x.name === p.name)));
      if (!m) out.push(F("R5.2", "mention-missing", `${label} is named but has no entry in mentions[]`, label));
      else if (m.entity_resolved !== true) out.push(F("R5.2", "mention-not-resolved", `${label}: mention is not a resolved entity (plain @text does not count)`, label));
      if (p?.name) {
        const compact = String(p.name).replace(/\s+/g, "");
        if (new RegExp(`@\\s*(${esc(String(p.name))}|${esc(compact)})`, "i").test(text)) out.push(F("R5.2", "plain-at-text", `${label} appears as plain @text; use a resolved mention`, label));
      }
      if (!p?.slug || !home) { if (!p?.slug) out.push(F("R5.2", "person-file-missing", `${label}: no slug`, label)); continue; }
      const path = join(home, "network", "people", `${p.slug}.json`);
      if (!existsSync(path)) { out.push(F("R5.2", "person-file-missing", `network/people/${p.slug}.json does not exist`, label)); continue; }
      let file: any;
      try { file = JSON.parse(readFileSync(path, "utf8")); } catch { out.push(F("R5.2", "person-file-unreadable", `network/people/${p.slug}.json is not valid JSON`, label)); continue; }
      if (!m) continue;
      const handle = normHandle(m.handle);
      const rejected = (Array.isArray(file?.rejected_handles) ? file.rejected_handles : []).map(normHandle);
      if (handle && rejected.includes(handle)) { out.push(F("R5.2", "rejected-handle", `${label}: handle ${m.handle} is in rejected_handles (same-name stranger)`, label)); continue; }
      const ok = verifiedHandles(file, surface);
      if (!handle) out.push(F("R5.2", "handle-missing", `${label}: mention has no handle`, label));
      else if (!ok.length) out.push(F("R5.2", "handle-unverified", `${label}: people file has no verified handle for ${surface}`, label));
      else if (!ok.includes(handle)) out.push(F("R5.2", "handle-mismatch", `${label}: handle ${m.handle} does not match the verified handle in the people file`, label));
    }
    // R5.3
    const isCompany = (m: any) => m?.type === "company";
    const personMentions = mentions.filter((m) => m && !isCompany(m));
    if (String(input.tool ?? "") === "ligosocial" && ctx.phase === "pre" && personMentions.length) out.push(F("R5.3", "person-in-ligosocial-create", "LigoSocial create payload tags only companies; add person mentions by editing the live item"));
    if (ctx.phase === "post" && people.length) {
      if (input.live_mentions_verified !== true) out.push(F("R5.3", "live-mentions-unverified", "live_mentions_verified:true is required once any person is named"));
      if (Number.isNaN(Date.parse(String(input.verified_at ?? "")))) out.push(F("R5.3", "verified-at-missing", "verified_at (parseable timestamp) is required with the live verification"));
    }
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();

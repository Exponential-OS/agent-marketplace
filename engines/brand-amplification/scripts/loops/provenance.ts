// R14.10: data collected for one platform must never be recorded as another platform's data.
import { fail, type Route } from "./core";

const DOMAINS: Record<string, string[]> = {
  linkedin: ["linkedin.com", "lnkd.in"],
  x: ["x.com", "twitter.com", "t.co"],
  substack: ["substack.com"],
  threads: ["threads.net", "threads.com"],
  instagram: ["instagram.com"],
  facebook: ["facebook.com", "fb.com", "fb.watch"],
  reddit: ["reddit.com", "redd.it"],
};

export function assertRouteSupportsSurface(surface: string, route: Route): void {
  if (route === "linkedin-community" && surface !== "linkedin") {
    throw fail("linkedin-community reads LinkedIn only; it cannot collect " + surface, "tool_unavailable");
  }
}

export function provenanceInstruction(surface: string): string {
  return " Collect ONLY data published on " + surface + ". Never substitute another platform's posts, comments or numbers, even when the post text is identical. Do not read saved local files to fill gaps. Return top-level \"source_surface\" set to the platform you actually read. If this route cannot read " + surface + ", return {\"records\":[],\"error\":\"<why>\"}.";
}

/** Check the declared platform and every recognizable post URL before anything is written. */
export function assertSurface(records: Record<string, unknown>[], surface: string, raw?: Record<string, unknown>): void {
  if (raw && raw.source_surface !== surface) {
    throw fail("collector source_surface " + JSON.stringify(raw.source_surface ?? null) + " does not match requested surface " + surface, "schema");
  }
  for (const r of records) {
    for (const k of ["surface", "source_surface"]) {
      if (r[k] !== undefined && r[k] !== null && r[k] !== "" && r[k] !== surface) {
        throw fail("record belongs to " + String(r[k]) + ", not " + surface, "schema");
      }
    }
    const u = typeof r.post_url === "string" ? r.post_url : "";
    let host = "";
    try { host = new URL(u).hostname.toLowerCase(); } catch { continue; }
    for (const [platform, domains] of Object.entries(DOMAINS)) {
      if (domains.some((d) => host === d || host.endsWith("." + d)) && platform !== surface) {
        throw fail("post URL belongs to " + platform + ", not " + surface + ": " + u, "schema");
      }
    }
  }
}

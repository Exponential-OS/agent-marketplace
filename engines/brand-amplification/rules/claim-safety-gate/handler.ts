#!/usr/bin/env bun
/**
 * claim-safety-gate — playbook R4.8 (never invent), R4.10 (IP firewall).
 * Input: { text, sources[], grounded_facts[], terms?, terms_file?, customer_names?, roadmap_terms?, disclosure_approval? }
 * sources entries are {text} objects or bare strings.
 */
import { readFileSync } from "node:fs";
import { defineGate, F, normText, sha256, urlsIn, type Finding } from "../../lib/gate-kit";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Interpretation: a number is grounded when its digits (commas ignored, sign/percent/$ ignored) appear as a whole number in a source. */
const coreNum = (t: string) => t.replace(/[,$%]/g, "");
const hasWord = (hay: string, term: string) => new RegExp(`(?<![\\w])${esc(term)}(?![\\w])`, "i").test(hay);

export const gate = defineGate({
  slug: "claim-safety-gate",
  rules: ["R4.8", "R4.10"],
  remediation: "Remove or source every number and quote (add the source text or a grounded fact), supply the IP term list from Anand, and get disclosure_approval for any customer or roadmap term.",
  run(input) {
    const out: Finding[] = [];
    const text = String(input.text ?? "");
    if (!text.trim()) out.push(F("R4.8", "text-missing", "text is required"));
    const srcTexts: string[] = [...(Array.isArray(input.sources) ? input.sources : []).map((s: any) => (typeof s === "string" ? s : String(s?.text ?? ""))), ...(Array.isArray(input.grounded_facts) ? input.grounded_facts : []).map((x: any) => String(x))].filter((x) => x.trim());
    const corpus = normText(srcTexts.join(" \n "));
    const corpusNum = corpus.replace(/(\d),(?=\d)/g, "$1");
    // R4.8
    let scan = text.replace(/[0-9#*]\uFE0F?\u20E3/g, " "); // keycap list numbers are not claims
    for (const u of urlsIn(scan)) scan = scan.split(u).join(" ");
    const quotes = [...scan.matchAll(/"([^"]+)"|\u201c([^\u201d]+)\u201d/g)].map((m) => m[1] ?? m[2]);
    const noQuotes = quotes.reduce((a, q) => a.split(q).join(" "), scan);
    const nums = [...noQuotes.matchAll(/\$?\d[\d,]*(?:\.\d+)?%?/g)].map((m) => m[0]);
    if ((nums.length || quotes.length) && srcTexts.length === 0) out.push(F("R4.8", "no-grounding", "text carries numbers or quotes but sources and grounded_facts are both empty (fail closed)"));
    else {
      for (const n of nums) { const c = coreNum(n).replace(/\.$/, ""); if (!new RegExp(`(?<![\\d.])${esc(c)}(?![\\d])`).test(corpusNum)) out.push(F("R4.8", "number-ungrounded", `"${n}" is not in any source or grounded fact`, n)); }
      for (const q of quotes) if (!corpus.toLowerCase().includes(normText(q).toLowerCase())) out.push(F("R4.8", "quote-ungrounded", `quoted span "${q}" is not in any source or grounded fact`, q));
    }
    // R4.10
    let terms: any = input.terms;
    if (terms === undefined && input.terms_file) { try { terms = JSON.parse(readFileSync(String(input.terms_file), "utf8")); } catch { terms = undefined; } }
    if (!Array.isArray(terms) || terms.filter((t) => typeof t === "string" && t.trim()).length === 0) out.push(F("R4.10", "ip-terms-not-loaded", "the IP term list is missing or empty; it must be supplied by Anand (terms or terms_file)"));
    else for (const t of terms) if (typeof t === "string" && t.trim() && hasWord(text, t.trim())) out.push(F("R4.10", "ip-term-present", `IP term "${t}" appears in the text`, t));
    const disclosed = [...(input.customer_names ?? []), ...(input.roadmap_terms ?? [])].filter((t: any) => typeof t === "string" && t.trim() && hasWord(text, t.trim()));
    if (disclosed.length) {
      const d = input.disclosure_approval;
      if (!d || String(d.by).toLowerCase() !== "anand" || d.text_sha256 !== sha256(text)) out.push(F("R4.10", "disclosure-unapproved", `customer/roadmap term(s) ${disclosed.join(", ")} need disclosure_approval {by:'anand', text_sha256 == sha256(text)}`));
    }
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();

# Class-aware image brand requirements

> **Superseded 2026-12-28 (playbook R12.6):** the nugget exemption this plan introduced (thewhyman.blog instead of thewhyman.com) is retired. `check.py` now rejects any class override whose `required_in_all` drops `@thewhyman` or `thewhyman.com`; the class mechanism itself stays for other relaxations.
status: approved (Gate A 2026-12-14; later refinements recorded under "Decisions made during build")
slug: image-gate-class-aware
ticket: XOS-519
repo: ~/aiprojects/brand-amplification-engine
branch: feat/image-gate-class-aware

## What
`rules/image-brand-completeness-gate` gains an optional `image_class`. A class can override which brand tokens are required. With no class, behaviour is today's.

## Why
The gate hard-requires `thewhyman.com` on every image (`image_requirements.required_in_all`). The 2026-12-13 footer decision gives nugget cards and carousels a footer of `@thewhyman` + `thewhyman.blog` only. A conforming nugget card exited 1 on `Missing required brand token 'thewhyman.com'` (reproduced on 0.66.0; adding only that token took it to WARN). Anand confirmed 2026-12-14: non-nugget images (slides, company graphics, article art) still need `thewhyman.com`. So the fix is per-class, not dropping the token.

## Design
- Spec shape (user data in `brand-spec.json`, read at runtime, not shipped here): `image_requirements.by_class.<class>` with optional keys `required_in_all`, `required_in_cta`, `required_in_company_context`. A key present REPLACES the top-level list for that class. A key absent INHERITS.
- Class source, by key PRESENCE (never truthiness): `asset.image_class` (campaign mode), then `image_class` in the input JSON, else none. The first level whose key exists wins; an explicit `null` there means "no class" and does not fall through. Only a present non-null value is validated.
- No class: top-level lists, unchanged.
- **Fail closed at every layer.** All spec-shape validation is one function, `_validate_requirements(spec)`, run on the ENTIRE `by_class` map on every invocation (a broken `by_class.carousel` BLOCKs a `nugget_card` check and a classless check). Every violation exits 1 with a JSON verdict naming the offending path and expected type, never a traceback: `by_class` not an object, class entry not an object, unknown key, non-list value, non-string item, empty list override, empty-string token in an override.
- Unknown class (including a spec with no `by_class`) exits 1, names the known classes or states none are defined.
- An invalid or unknown INPUT-level `image_class` BLOCKs in every mode before any asset is judged, even when no asset consults it (no HTML assets, or every asset sets its own).
- Non-object context JSON and non-string `campaign_file` / `html_file` / `brand_spec` BLOCK with a JSON verdict.
- Campaign mode, bad class on one asset: that asset gets its own `blocked` entry, siblings are still checked and reported, overall BLOCK. Spec-shape errors abort before any per-asset output.
- Output: single-file verdicts carry top-level `image_class` (null when none). Campaign verdicts carry `image_class` inside each `blocked`/`warned` entry and a top-level `image_classes` map `{file: class-or-null}`. `passed` STAYS a list of filename strings.

## Scope
- In: `rules/image-brand-completeness-gate/{check.py,HOW.py,manifest.json}`, `tests/test_image_brand_completeness_gate.py`, `CHANGELOG.md`, version 0.67.0 (`package.json`, `.claude-plugin/plugin.json`).
- Out: the live `brand-spec.json` (workspace data, owned by the footer-decision branch), nugget templates, `validate-campaign-preflight.py`, `MIN_SVG_CHILDREN`.

## Evidence recorded at design review
- `campaign.schema.json` declares `asset` objects with `properties` only, no `additionalProperties: false`, so a new `asset.image_class` key is tolerated. `test_preflight_forwards_class` runs the real preflight to prove it end to end.
- The 0.66.0 gate reads only the three known keys via `.get`, so it ignores an unknown `by_class` key rather than erroring.
- The gate's own `manifest.json` carries a separate per-rule version (1.0.0 to 1.1.0). It is not part of the plugin-version agreement.

## Acceptance criteria
Every criterion names the command that proves it. Tests run with `pytest` (the default `python3` has no pytest here).
- [ ] No class: behaviour unchanged except the added `image_class: null`. verify: `pytest tests/test_image_brand_completeness_gate.py -k no_class -q` → pass
- [ ] A nugget card with `@thewhyman` + `thewhyman.blog` and no `.com` PASSes with `image_class: "nugget_card"`. verify: `-k nugget_passes` → pass
- [ ] The SAME card with no class BLOCKs on `.com` (mutation check: the pass comes from the class, not a loosened gate). verify: `-k same_card_no_class_blocks` → pass
- [ ] A class that overrides nothing still requires `.com`. verify: `-k inherits` → pass
- [ ] Unknown class exits 1 and names the known classes; no fallback. verify: `-k unknown_class` → pass
- [ ] Unknown key in a class entry exits 1 naming the valid keys. verify: `-k unknown_key` → pass
- [ ] A non-list or non-string-item value exits 1 naming key and type. verify: `-k bad_value_type` → pass
- [ ] Container shape errors (by_class as list/string, class entry as string) exit 1, no traceback. verify: `-k bad_container_type` → pass
- [ ] A malformed class other than the resolved one still BLOCKs. verify: `-k broken_other_class` → pass
- [ ] A class supplied while the spec has no `by_class` exits 1, "no classes defined". verify: `-k class_without_by_class` → pass
- [ ] Present-but-invalid `image_class` (empty, non-string) exits 1 at asset and input level; resolution is by presence. verify: `-k bad_class_value` → pass
- [ ] Empty-list override of any of the three keys exits 1. verify: `-k empty_list_override` → pass
- [ ] Empty-string or whitespace-only token in an override, and a blank class name, exit 1. verify: `-k blank_class_name_or_token` → pass
- [ ] Empty-string token in an override exits 1. verify: `-k empty_string_token_override` → pass
- [ ] Partial override: omitted keys inherit. verify: `-k partial_override` → pass
- [ ] Campaign mode honours per-asset class; one nugget asset passes while an untagged sibling BLOCKs; per-asset class reported. verify: `-k campaign_per_asset` → pass
- [ ] Campaign mode with no class anywhere differs from 0.66.0 only by the `image_classes` map. verify: `-k campaign_no_class_compat` → pass
- [ ] Campaign mode: an UNTAGGED asset inherits the input-level class (passes under `nugget_card`, BLOCKs without it). verify: `-k campaign_input_class_default` → pass
- [ ] Campaign mode: `asset.image_class: null` opts one asset OUT of an input-level class and it is judged by the top-level lists. verify: `-k asset_null_opts_out` → pass
- [ ] Invalid input-level class BLOCKs with no HTML assets and when every asset sets its own class. verify: `-k input_class_validated` → pass
- [ ] Non-object context JSON and non-string path fields BLOCK without a traceback. verify: `-k "non_object_context or non_string_path"` → pass
- [ ] `HOW.py` forwards `image_class` (self-proving: a card that fails top-level rules exits 0 only if the class was forwarded). verify: `-k how_forwards_image_class` → pass
- [ ] The unchanged `validate-campaign-preflight.py` accepts a campaign carrying `asset.image_class` and records the gate result. NOTE: preflight reads `status` while this gate emits `verdict`, so it DISPLAYS this gate as WARN whatever the outcome (pre-existing, filed as XOS-527, deliberately not fixed here because it would start blocking campaigns that pass today). verify: `-k preflight_forwards_class` → pass
- [ ] Manifest valid and documents `image_class`; versions agree at 0.67.0. verify: `python3 -c "import json;assert 'image_class' in json.load(open('rules/image-brand-completeness-gate/manifest.json'))['input_schema']"` and `grep -c 0.67.0 package.json .claude-plugin/plugin.json CHANGELOG.md` → exit 0, each ≥ 1
- [ ] Whole suite green. verify: `pytest tests/test_image_brand_completeness_gate.py -q` → all pass

- [ ] The same file declared with two different classes BLOCKs (no silent first-wins). verify: `-k same_file_with_conflicting_classes` → pass
- [ ] `image_classes` is keyed by path relative to the campaign folder, so same-named files in different folders do not collide. verify: `-k image_classes_keyed_by_path` → pass
- [ ] An unreadable template (directory, NUL-byte path, bad encoding) BLOCKs without a traceback, and in campaign mode does not abort siblings. verify: `-k "unreadable"` → pass
- [ ] A non-string `asset.file` BLOCKs naming the field, no traceback. verify: `-k non_string_asset_file` → pass
- [ ] Un-normalized paths (`sub/../card.png`) cannot dodge the conflicting-class check; the same file with the same class declared twice is checked once. verify: `-k "unnormalized_path or declared_twice"` → pass
- [ ] Falsy non-string `asset.file` values (0, false, [], {}) also BLOCK; `files_checked` counts unique files, not declarations; `..`/absolute spellings of one file are one file. verify: `-k "non_string_asset_file or declared_twice or dotdot_and_absolute"` → pass

## Known limit (documented, unchanged)
An asset whose `.html` counterpart does not exist is skipped, as in 0.66.0, so a class declared on it is never validated. There is no template to apply the class to. If no asset has a template at all, the gate WARNs as before, and an invalid INPUT-level class still BLOCKs first.

## Residual jury flags, accepted (final Stage-6 verdict: pass, 95%, Google + OpenAI, not degraded)
- `asset.file: null` is treated as "no file", identical to an absent key, as in 0.66.0.
- An asset path containing a NUL byte reports as non-existent from `Path.exists()`, so a campaign-level asset with one is skipped like a missing template (single-file mode BLOCKs).
- Deeply nested hostile JSON is now caught (`-k deeply_nested`).

## Unverifiable criteria
- [ ] `bottom_bar_format` in the live spec has no `.com`, so a card copied from it blocks under the general rule. A workspace-data fix, and which class it describes is a brand call. Needs Anand.

## Decisions made during build
- Null semantics follow the code: key presence decides, `null` = no class and does not fall through (so `asset.image_class: null` opts one asset out of an input-level class).
- Empty overrides are rejected: a class that requires nothing is a silent weakening. To require less, list fewer tokens.
- Cross-family jury (Stage 6) found, and this PR fixed: empty-string token, invalid input-level class failing open, non-object context traceback, non-string path traceback.

## Rollout order and rollback
- Install 0.67.0 BEFORE `by_class` lands in any live `brand-spec.json`. The reverse skew is safe: 0.66.0 ignores `by_class`, nugget cards just keep blocking until upgraded.
- Rollback: revert the PR. While no spec carries `by_class` nothing observable changes. Once the footer-decision data ships, rollback also means removing `by_class` from the live spec.

## Change manifest
```
+ added     tests/test_image_brand_completeness_gate.py
~ modified  rules/image-brand-completeness-gate/check.py
~ modified  rules/image-brand-completeness-gate/HOW.py
~ modified  rules/image-brand-completeness-gate/manifest.json
~ modified  CHANGELOG.md
~ modified  package.json
~ modified  .claude-plugin/plugin.json
− removed:  (none)
⚙ migrated: (none)
```


## Design-review verdict (Gate-A.7)

- verdict: YELLOW
- cycle: 1
- reviewer: anthropic/claude-fable-5
- cross_family: not_required
- manifest_sha256: 721e1625481c71df731d4ca4d8ee767ddb470f4a2643f80296e4d7320bd2f557
- timestamp: 2026-12-14T23:04:28.441Z
- findings:
  - [YELLOW] missing-requirements: Two behaviors the Design section specifies have no verifying acceptance criterion: (a) campaign mode where an UNTAGGED asset inherits the input-level `image_class` (resolution order says `asset.image_class` then input JSON `image_class` — add a test where an input-level `nugget_card` class makes an untagged conforming card pass while the gate stays strict elsewhere), and (b) `asset.image_class: null` opting one asset OUT of an input-level class so it is judged by the top-level lists (stated explicitly under 'Decisions made during build'). Add two criteria with named pytest -k commands (e.g. `-k campaign_input_class_default` and `-k asset_null_opts_out`). Class-A additive fix: clarifies test coverage only, no scope or behavior change.
- adjustments:
  - Class B; applied=false: Two behaviors the Design section specifies have no verifying acceptance criterion: (a) campaign mode where an UNTAGGED asset inherits the input-level `image_class` (resolution order says `asset.image_class` then input JSON `image_class` — add a test where an input-level `nugget_card` class makes an untagged conforming card pass while the gate stays strict elsewhere), and (b) `asset.image_class: null` opting one asset OUT of an input-level class so it is judged by the top-level lists (stated explicitly under 'Decisions made during build'). Add two criteria with named pytest -k commands (e.g. `-k campaign_input_class_default` and `-k asset_null_opts_out`). Class-A additive fix: clarifies test coverage only, no scope or behavior change.


## Design-review verdict (Gate-A.7)

- verdict: GREEN
- cycle: 2
- reviewer: anthropic/claude-fable-5
- cross_family: not_required
- manifest_sha256: 721e1625481c71df731d4ca4d8ee767ddb470f4a2643f80296e4d7320bd2f557
- timestamp: 2026-12-14T23:05:56.347Z
- findings: none

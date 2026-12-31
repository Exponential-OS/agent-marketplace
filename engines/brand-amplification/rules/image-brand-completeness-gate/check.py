#!/usr/bin/env python3
"""
check.py — image-brand-completeness-gate logic.

Two checks:
  1. BRAND SIGNATURE — required handles must appear in HTML source.
     BLOCK if any required_in_all handle is missing.
     WARN if any required_in_cta or required_in_company_context handle is missing.

  2. VISUAL CONTENT — image must contain substantive SVG (not just text on dark bg).
     BLOCK if no <svg> element OR svg has fewer than MIN_SVG_CHILDREN child elements.

Reads brand tokens from brand-spec.json (co-located in the skills directory, or
passed via brand_spec field in context JSON).

Exit codes: 0=PASS, 1=BLOCK, 2=WARN
"""
from __future__ import annotations

import json
import os
import pathlib
import re
import sys
from typing import Optional

# Minimum number of child elements inside <svg> to count as "substantive visual"
MIN_SVG_CHILDREN = 5

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
REQUIREMENT_KEYS = ("required_in_all", "required_in_cta", "required_in_company_context")


def _career_home_brand_spec() -> pathlib.Path | None:
    """Resolve brand-spec path from $CAREER_HOME. Returns None if env var not set."""
    raw = os.environ.get("CAREER_HOME")
    if not raw:
        return None
    return pathlib.Path(raw).expanduser() / "brand-amplification" / "identity" / "brand-spec.json"


def _load_brand_spec(override: Optional[str]) -> dict:
    if override:
        p = pathlib.Path(override)
        if p.exists():
            return json.loads(p.read_text())
        return {}
    career_home_path = _career_home_brand_spec()
    if career_home_path and career_home_path.exists():
        return json.loads(career_home_path.read_text())
    return {}


def _validate_requirements(spec: dict) -> None:
    """Validate the entire requirements map before checking any asset.

    Shape failures are ValueErrors converted to JSON BLOCK verdicts by main.
    Empty top-level lists retain their legacy meaning; class overrides must
    contain at least one string and may only use the three requirement keys.
    """
    if not isinstance(spec, dict):
        raise ValueError("brand_spec: expected an object.")
    requirements = spec.get("image_requirements", {})
    if not isinstance(requirements, dict):
        raise ValueError("image_requirements: expected an object.")
    by_class = requirements.get("by_class", {})
    if not isinstance(by_class, dict):
        raise ValueError("image_requirements.by_class: expected an object of class entries.")

    for name in by_class:
        if not isinstance(name, str) or not name.strip():
            raise ValueError("image_requirements.by_class: class names must be non-empty strings.")
    entries = [("image_requirements", requirements, False)]
    entries.extend((f"image_requirements.by_class.{name}", entry, True)
                   for name, entry in by_class.items())
    for path, entry, is_override in entries:
        if not isinstance(entry, dict):
            raise ValueError(f"{path}: expected an object of requirement lists.")
        for key, value in entry.items():
            if key not in REQUIREMENT_KEYS:
                if is_override:
                    raise ValueError(
                        f"{path}.{key}: unknown key; expected a non-empty list of strings "
                        f"under a valid key: {', '.join(REQUIREMENT_KEYS)}."
                    )
                continue
            if not isinstance(value, list) or (is_override and len(value) == 0):
                expected = "a non-empty list of strings" if is_override else "a list of strings"
                raise ValueError(f"{path}.{key}: expected {expected}.")
            for index, item in enumerate(value):
                if not isinstance(item, str):
                    raise ValueError(f"{path}.{key}[{index}]: expected a string.")
                if is_override and item.strip() == "":
                    raise ValueError(f"{path}.{key}[{index}]: expected a non-blank string (an empty token matches every image).")
            # Playbook R12.6 (Anand, 2026-12-26/28): EVERY image shows @thewhyman and thewhyman.com. The 2026-12-13 nugget
            # exemption (thewhyman.blog instead of .com) is retired, so a class override cannot drop either handle.
            if is_override and key == "required_in_all":
                for must in ("@thewhyman", "thewhyman.com"):
                    if must not in value:
                        raise ValueError(f"{path}.{key}: must keep {must!r} (playbook R12.6: every image shows @thewhyman and thewhyman.com; class exemptions are retired).")


def _resolve_image_class(ctx: dict, asset: Optional[dict] = None) -> object:
    """First present key wins, including null and values that will be rejected."""
    if asset is not None and "image_class" in asset:
        return asset["image_class"]
    if "image_class" in ctx:
        return ctx["image_class"]
    return None


def _spec_for_class(spec: dict, image_class: object) -> dict:
    """Select overrides after global shape validation; never fall back on errors."""
    if image_class is None:
        return spec
    if not isinstance(image_class, str) or image_class == "":
        raise ValueError("image_class: expected a non-empty string (or null for no class).")
    requirements = spec.get("image_requirements", {})
    by_class = requirements.get("by_class", {})
    if image_class not in by_class:
        known = ", ".join(sorted(by_class)) if by_class else "none (no classes defined)"
        raise ValueError(f"Unknown image_class {image_class!r}. Known classes: {known}.")
    return {**spec, "image_requirements": {**requirements, **by_class[image_class]}}


def _check_brand_handles(html_source: str, brand_spec: dict) -> tuple[list[str], list[str]]:
    """Returns (block_missing, warn_missing) handle lists."""
    handles = brand_spec.get("handles", {})
    image_req = brand_spec.get("image_requirements", {})

    required_block = image_req.get("required_in_all", [])
    required_warn_cta = image_req.get("required_in_cta", [])
    required_warn_company = image_req.get("required_in_company_context", [])
    required_warn = required_warn_cta + required_warn_company

    block_missing = [tok for tok in required_block if tok not in html_source]
    warn_missing = [tok for tok in required_warn if tok not in html_source]

    return block_missing, warn_missing


def _count_svg_children(html_source: str) -> int:
    """Count direct child elements inside first <svg>...</svg> block."""
    svg_match = re.search(r'<svg\b[^>]*>(.*?)</svg>', html_source, re.DOTALL | re.IGNORECASE)
    if not svg_match:
        return 0
    svg_inner = svg_match.group(1)
    # Count opening tags (circle, line, rect, path, text, ellipse, polygon, polyline, g, etc.)
    children = re.findall(r'<(circle|line|rect|path|text|ellipse|polygon|polyline|g|use)\b', svg_inner, re.IGNORECASE)
    return len(children)


def _safe_svg_count(html_path: pathlib.Path) -> int:
    try:
        return _count_svg_children(html_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return 0


def _campaign_key(html_path: pathlib.Path, campaign_file: str) -> str:
    """Stable per-file key for image_classes: path relative to the campaign folder."""
    try:
        base = pathlib.Path(campaign_file).parent.resolve()
        return html_path.resolve().relative_to(base).as_posix()
    except (ValueError, OSError):
        return os.path.realpath(str(html_path))


def _collect_html_assets_from_campaign(campaign_file: str) -> list[tuple[pathlib.Path, dict]]:
    """Find .html counterparts of asset.file references, retaining asset metadata."""
    campaign_path = pathlib.Path(campaign_file)
    if not campaign_path.exists():
        return []
    try:
        campaign = json.loads(campaign_path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return []

    seen: set[tuple[str, bool, str]] = set()
    html_assets: list[tuple[pathlib.Path, dict]] = []

    def _collect(node: object) -> None:
        if isinstance(node, dict):
            asset = node.get("asset") or {}
            if isinstance(asset, dict):
                file_val = asset.get("file", "")
            else:
                file_val = str(asset) if asset else ""
            if file_val not in (None, "") and not isinstance(file_val, str):
                raise ValueError(f"asset.file: expected a string path, got {type(file_val).__name__}.")
            declared = isinstance(asset, dict) and "image_class" in asset
            dedupe_key = (file_val, declared, repr(asset.get("image_class")) if declared else "")
            if file_val and dedupe_key not in seen:
                seen.add(dedupe_key)
                # Resolve relative to campaign directory
                abs_png = campaign_path.parent / file_val
                abs_html = abs_png.with_suffix(".html")
                if abs_html.exists():
                    html_assets.append((abs_html, asset if isinstance(asset, dict) else {}))
            for v in node.values():
                _collect(v)
        elif isinstance(node, list):
            for item in node:
                _collect(item)

    _collect(campaign)
    return html_assets


def _check_single_file(
    html_path: pathlib.Path,
    brand_spec: dict,
) -> tuple[str, list[str], list[str], int]:
    """Returns (file_name, block_issues, warn_issues, svg_child_count)."""
    html_source = html_path.read_text(encoding="utf-8")
    issues_block: list[str] = []
    issues_warn: list[str] = []

    if brand_spec:
        block_missing, warn_missing = _check_brand_handles(html_source, brand_spec)
        for tok in block_missing:
            issues_block.append(
                f"Missing required brand token '{tok}'. "
                f"Add it to the image's signature/bottom bar."
            )
        for tok in warn_missing:
            issues_warn.append(
                f"Missing recommended brand token '{tok}'. "
                f"Consider adding to signature for full contact card."
            )
    else:
        issues_warn.append(
            "brand-spec.json not found — brand handle check skipped."
        )

    svg_child_count = _count_svg_children(html_source)
    if svg_child_count == 0:
        issues_block.append(
            "No <svg> element found. Images must contain a substantive visual. "
            "Add an SVG graphic — network diagram, chart, icon composition, or illustration."
        )
    elif svg_child_count < MIN_SVG_CHILDREN:
        issues_block.append(
            f"SVG has only {svg_child_count} child element(s) — minimum {MIN_SVG_CHILDREN} required. "
            f"A decorative glow or single circle does not count as a visual."
        )

    return html_path.name, issues_block, issues_warn, svg_child_count


def _main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"verdict": "BLOCK", "reason": "No context JSON passed.", "image_class": None}))
        return 1

    try:
        ctx = json.loads(sys.argv[1])
    except json.JSONDecodeError as e:
        print(json.dumps({"verdict": "BLOCK", "reason": f"Invalid JSON: {e}", "image_class": None}))
        return 1

    if not isinstance(ctx, dict):
        print(json.dumps({"verdict": "BLOCK", "reason": "Context JSON must be an object.", "image_class": None}))
        return 1
    for field in ("campaign_file", "html_file", "brand_spec"):
        if ctx.get(field) is not None and not isinstance(ctx[field], str):
            print(json.dumps({"verdict": "BLOCK", "reason": f"{field}: expected a string path.", "image_class": None}))
            return 1

    image_class = _resolve_image_class(ctx)
    campaign_file = ctx.get("campaign_file")
    receipt = {"image_classes": {}} if campaign_file else {"image_class": image_class}
    try:
        brand_spec = _load_brand_spec(ctx.get("brand_spec"))
        _validate_requirements(brand_spec)
        _spec_for_class(brand_spec, image_class)  # an invalid input-level class must BLOCK even if no asset consults it
    except (ValueError, OSError) as e:
        print(json.dumps({"verdict": "BLOCK", "reason": str(e), **receipt}))
        return 1

    # --- Mode 1: campaign_file → find all HTML assets automatically ---
    if campaign_file:
        html_assets = _collect_html_assets_from_campaign(campaign_file)
        if not html_assets:
            print(json.dumps({
                "verdict": "WARN",
                "reason": "No HTML image templates found for this campaign (no .html counterpart for any asset.file PNG). "
                          "If the campaign has image assets, ensure .html source files exist alongside the PNGs.",
                "campaign_file": campaign_file,
                "image_classes": {},
            }))
            return 2

        all_blocks: list[dict] = []
        all_warns: list[dict] = []
        passed: list[str] = []
        image_classes: dict[str, object] = {}

        for hp, asset in html_assets:
            asset_class = _resolve_image_class(ctx, asset)
            key = _campaign_key(hp, campaign_file)
            if key in image_classes and image_classes[key] == asset_class:
                continue  # same file, same class, declared twice: checked once
            if key in image_classes and image_classes[key] != asset_class:
                all_blocks.append({
                    "file": hp.name, "svg_child_count": _safe_svg_count(hp),
                    "issues": [f"{key}: declared with conflicting image_class values "
                               f"({image_classes[key]!r} and {asset_class!r}); give one file one class."],
                    "image_class": asset_class,
                })
                continue
            image_classes[key] = asset_class
            try:
                effective_spec = _spec_for_class(brand_spec, asset_class)
            except ValueError as e:
                all_blocks.append({
                    "file": hp.name, "svg_child_count": _safe_svg_count(hp),
                    "issues": [str(e)], "image_class": asset_class,
                })
                continue
            try:
                fname, blk, wrn, svg_n = _check_single_file(hp, effective_spec)
            except (OSError, ValueError) as e:
                all_blocks.append({
                    "file": hp.name, "svg_child_count": 0,
                    "issues": [f"{key}: cannot read template ({type(e).__name__}: {e})."],
                    "image_class": asset_class,
                })
                continue
            if blk:
                all_blocks.append({"file": fname, "svg_child_count": svg_n, "issues": blk,
                                   "image_class": asset_class})
            elif wrn:
                all_warns.append({"file": fname, "issues": wrn, "image_class": asset_class})
            else:
                passed.append(fname)

        if all_blocks:
            print(json.dumps({
                "verdict": "BLOCK",
                "files_checked": len(image_classes),
                "image_classes": image_classes,
                "blocked": all_blocks,
                "warned": all_warns,
                "passed": passed,
                "remediation": (
                    "Fix all BLOCK issues before this campaign ships. "
                    "Every image needs: (1) full brand signature (handles from brand-spec.json), "
                    "(2) substantive SVG visual (≥5 elements)."
                ),
            }, indent=2))
            return 1

        if all_warns:
            print(json.dumps({
                "verdict": "WARN",
                "files_checked": len(image_classes),
                "image_classes": image_classes,
                "warned": all_warns,
                "passed": passed,
            }, indent=2))
            return 2

        print(json.dumps({
            "verdict": "PASS",
            "files_checked": len(image_classes),
            "image_classes": image_classes,
            "passed": passed,
        }, indent=2))
        return 0

    # --- Mode 2: html_file → check a single file ---
    try:
        brand_spec = _spec_for_class(brand_spec, image_class)
    except ValueError as e:
        print(json.dumps({"verdict": "BLOCK", "reason": str(e), "image_class": image_class}))
        return 1

    html_file = ctx.get("html_file")
    if not html_file:
        print(json.dumps({
            "verdict": "BLOCK",
            "reason": "Provide either html_file (single template) or campaign_file (all templates).",
            "image_class": image_class,
        }))
        return 1

    html_path = pathlib.Path(html_file)
    if not html_path.exists():
        print(json.dumps({
            "verdict": "BLOCK",
            "reason": f"File not found: {html_file}",
            "remediation": "Verify the path exists before running the gate.",
            "image_class": image_class,
        }))
        return 1

    fname, issues_block, issues_warn, svg_child_count = _check_single_file(html_path, brand_spec)

    if issues_block:
        print(json.dumps({
            "verdict": "BLOCK",
            "file": fname,
            "image_class": image_class,
            "svg_child_count": svg_child_count,
            "block_issues": issues_block,
            "warn_issues": issues_warn,
            "remediation": (
                "Fix all BLOCK issues before this template can be used in a campaign. "
                "Every image needs: (1) full brand signature, (2) substantive SVG visual."
            ),
        }, indent=2))
        return 1

    if issues_warn:
        print(json.dumps({
            "verdict": "WARN",
            "file": fname,
            "image_class": image_class,
            "svg_child_count": svg_child_count,
            "warn_issues": issues_warn,
        }, indent=2))
        return 2

    print(json.dumps({
        "verdict": "PASS",
        "file": fname,
        "image_class": image_class,
        "svg_child_count": svg_child_count,
        "brand_tokens_verified": True,
    }, indent=2))
    return 0


def main() -> int:
    """Entry point. Any unreadable/malformed input becomes a JSON BLOCK, never a traceback."""
    try:
        return _main()
    except (OSError, ValueError, RecursionError) as e:  # incl. UnicodeDecodeError, NUL-byte paths, directories, hostile nesting
        print(json.dumps({"verdict": "BLOCK", "reason": f"{type(e).__name__}: {e}", "image_class": None}))
        return 1


if __name__ == "__main__":
    sys.exit(main())

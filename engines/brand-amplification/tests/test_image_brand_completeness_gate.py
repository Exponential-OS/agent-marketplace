"""XOS-519 acceptance tests: class resolution, fail-closed shapes, and receipts."""
import json
from pathlib import Path
import runpy
import subprocess
import sys

import pytest


ROOT = Path(__file__).resolve().parents[1]
GATE = ROOT / "rules" / "image-brand-completeness-gate"
LIST_KEYS = ("required_in_all", "required_in_cta", "required_in_company_context")
MISSING_COM = (
    "Missing required brand token 'The Why Man'. "
    "Add it to the image's signature/bottom bar."
)


@pytest.fixture
def spec():
    return {"image_requirements": {
        "required_in_all": ["@thewhyman", "thewhyman.com", "The Why Man"],
        "required_in_cta": [],
        "required_in_company_context": [],
        "by_class": {
            "nugget_card": {"required_in_all": ["@thewhyman", "thewhyman.com"]},
            "article_art": {},
        },
    }}


@pytest.fixture
def card(tmp_path):
    def make(name="card", extra=""):
        path = tmp_path / f"{name}.html"
        path.write_text(
            "<html><body><svg>" + '<circle r="1"/>' * 5
            + f"</svg><footer>@thewhyman thewhyman.com {extra}</footer></body></html>",
            encoding="utf-8",
        )
        return path
    return make


@pytest.fixture
def campaign(tmp_path):
    def make(*assets):
        path = tmp_path / "campaign.json"
        path.write_text(json.dumps({"spokes": [{"asset": asset} for asset in assets]}))
        return path
    return make


@pytest.fixture
def gate(tmp_path):
    def run(spec, **context):
        spec_path = tmp_path / "brand-spec.json"
        spec_path.write_text(json.dumps(spec))
        context = {key: str(value) if isinstance(value, Path) else value
                   for key, value in context.items()}
        proc = subprocess.run(
            [sys.executable, str(GATE / "check.py"),
             json.dumps({"brand_spec": str(spec_path), **context})],
            capture_output=True, text=True, timeout=10,
        )
        assert proc.stderr == "", proc.stderr
        verdict = json.loads(proc.stdout)
        assert proc.returncode == {"PASS": 0, "BLOCK": 1, "WARN": 2}[verdict["verdict"]]
        return proc.returncode, verdict
    return run


def assert_shape_error(result, path, expected):
    code, verdict = result
    assert code == 1
    assert path in verdict["reason"]
    assert expected in verdict["reason"]
    assert "passed" not in verdict
    assert "blocked" not in verdict
    assert "warned" not in verdict
    assert "files_checked" not in verdict
    assert not verdict.get("image_classes")


@pytest.mark.parametrize("class_context", [{}, {"image_class": None}])
def test_no_class(gate, card, spec, class_context):
    del spec["image_requirements"]["by_class"]
    code, verdict = gate(spec, html_file=card(), **class_context)
    assert code == 1
    assert verdict == {
        "verdict": "BLOCK", "file": "card.html", "svg_child_count": 5,
        "block_issues": [MISSING_COM], "warn_issues": [], "image_class": None,
        "remediation": (
            "Fix all BLOCK issues before this template can be used in a campaign. "
            "Every image needs: (1) full brand signature, (2) substantive SVG visual."
        ),
    }


def test_nugget_passes(gate, card, spec):
    code, verdict = gate(spec, html_file=card(), image_class="nugget_card")
    assert code == 0
    assert verdict == {
        "verdict": "PASS", "file": "card.html", "svg_child_count": 5,
        "brand_tokens_verified": True, "image_class": "nugget_card",
    }


def test_same_card_no_class_blocks(gate, card, spec):
    path = card()
    assert gate(spec, html_file=path, image_class="nugget_card")[0] == 0
    code, verdict = gate(spec, html_file=path)
    assert code == 1
    assert verdict["block_issues"] == [MISSING_COM]
    assert verdict["image_class"] is None


def test_inherits(gate, card, spec):
    code, verdict = gate(spec, html_file=card(), image_class="article_art")
    assert code == 1
    assert verdict["block_issues"] == [MISSING_COM]
    assert verdict["image_class"] == "article_art"


def test_unknown_class(gate, card, spec, campaign):
    good = card("good")
    bad = card("bad", "The Why Man")
    code, verdict = gate(spec, html_file=bad, image_class="nugget_typo")
    assert code == 1
    assert "Unknown" in verdict["reason"]
    assert "nugget_typo" in verdict["reason"]
    assert "article_art" in verdict["reason"]
    assert "nugget_card" in verdict["reason"]
    assert verdict["image_class"] == "nugget_typo"
    code, verdict = gate(spec, campaign_file=campaign(
        {"file": "bad.png", "image_class": "nugget_typo"},
        {"file": "good.png", "image_class": "nugget_card"},
    ))
    assert code == 1
    assert verdict["files_checked"] == 2
    assert verdict["passed"] == [good.name]
    assert verdict["blocked"][0]["file"] == bad.name
    assert verdict["blocked"][0]["image_class"] == "nugget_typo"
    assert "Unknown" in verdict["blocked"][0]["issues"][0]
    assert verdict["image_classes"] == {"bad.html": "nugget_typo", "good.html": "nugget_card"}


def test_unknown_key(gate, card, spec):
    spec["image_requirements"]["by_class"]["nugget_card"]["required_in_al"] = ["x"]
    result = gate(spec, html_file=card(), image_class="nugget_card")
    assert_shape_error(result, "image_requirements.by_class.nugget_card.required_in_al", "expected")
    for key in LIST_KEYS:
        assert key in result[1]["reason"]


@pytest.mark.parametrize("key", LIST_KEYS)
@pytest.mark.parametrize("value", ["thewhyman.com", None, 0, {}, ["ok", 7]])
def test_bad_value_type(gate, card, spec, key, value):
    spec["image_requirements"]["by_class"]["nugget_card"][key] = value
    assert_shape_error(
        gate(spec, html_file=card(), image_class="nugget_card"),
        f"image_requirements.by_class.nugget_card.{key}", "string",
    )


@pytest.mark.parametrize("value,path", [
    ([], "image_requirements.by_class"),
    ("bad", "image_requirements.by_class"),
    (None, "image_requirements.by_class"),
    ({"nugget_card": "bad"}, "image_requirements.by_class.nugget_card"),
    ({"nugget_card": []}, "image_requirements.by_class.nugget_card"),
    ({"nugget_card": None}, "image_requirements.by_class.nugget_card"),
])
def test_bad_container_type(gate, card, spec, value, path):
    spec["image_requirements"]["by_class"] = value
    assert_shape_error(gate(spec, html_file=card(), image_class="nugget_card"), path, "object")


@pytest.mark.parametrize("class_context", [{}, {"image_class": "nugget_card"}])
@pytest.mark.parametrize("broken", [
    "bad", {"required_in_al": ["x"]}, {"required_in_cta": "bad"},
    {"required_in_cta": [1]}, {"required_in_company_context": []},
])
def test_broken_other_class(gate, card, spec, campaign, class_context, broken):
    spec["image_requirements"]["by_class"]["carousel"] = broken
    path = card()
    for context in (
        {"html_file": path, **class_context},
        {"campaign_file": campaign({"file": "card.png", **class_context})},
    ):
        assert_shape_error(gate(spec, **context), "image_requirements.by_class.carousel", "expected")


def test_class_without_by_class(gate, card, spec):
    del spec["image_requirements"]["by_class"]
    code, verdict = gate(spec, html_file=card(extra="The Why Man"), image_class="nugget_card")
    assert code == 1
    assert "Unknown" in verdict["reason"]
    assert "no classes defined" in verdict["reason"].lower()


@pytest.mark.parametrize("value", ["", 0, False, [], {}, ["nugget_card"]])
def test_bad_class_value(gate, card, spec, campaign, value):
    card("bad", "The Why Man")
    card("good")
    code, verdict = gate(spec, html_file=card(), image_class=value)
    assert code == 1
    assert "image_class" in verdict["reason"]
    assert "non-empty string" in verdict["reason"]
    assert verdict["image_class"] == value
    # Asset presence must beat a valid context class, even for falsey values.
    code, verdict = gate(spec, image_class="nugget_card", campaign_file=campaign(
        {"file": "bad.png", "image_class": value},
        {"file": "good.png", "image_class": "nugget_card"},
    ))
    assert code == 1
    assert verdict["passed"] == ["good.html"]
    assert verdict["blocked"][0]["image_class"] == value
    assert "non-empty string" in verdict["blocked"][0]["issues"][0]
    assert verdict["image_classes"] == {"bad.html": value, "good.html": "nugget_card"}
    # An invalid INPUT-level class is a malformed input: BLOCK before any asset is judged,
    # even when every asset carries a valid class of its own (jury finding, fail-open fix).
    code, verdict = gate(spec, image_class=value, campaign_file=campaign(
        {"file": "bad.png"}, {"file": "good.png", "image_class": "nugget_card"},
    ))
    assert code == 1
    assert "non-empty string" in verdict["reason"]
    assert "passed" not in verdict and "blocked" not in verdict


@pytest.mark.parametrize("key", LIST_KEYS)
@pytest.mark.parametrize("class_context", [{}, {"image_class": "nugget_card"}])
def test_empty_list_override(gate, card, spec, key, class_context):
    spec["image_requirements"]["by_class"]["nugget_card"][key] = []
    assert_shape_error(gate(spec, html_file=card(), **class_context),
                       f"image_requirements.by_class.nugget_card.{key}", "non-empty list")


@pytest.mark.parametrize("key,other", [
    ("required_in_cta", "required_in_company_context"),
    ("required_in_company_context", "required_in_cta"),
])
def test_partial_override(gate, card, spec, key, other):
    req = spec["image_requirements"]
    req[key] = ["old-warning"]
    req[other] = ["inherited-warning"]
    req["by_class"]["article_art"] = {key: ["new-warning"]}
    code, verdict = gate(spec, html_file=card(), image_class="article_art")
    assert code == 1
    assert verdict["block_issues"] == [MISSING_COM]
    assert len(verdict["warn_issues"]) == 2
    assert "new-warning" in " ".join(verdict["warn_issues"])
    assert "inherited-warning" in " ".join(verdict["warn_issues"])
    assert "old-warning" not in " ".join(verdict["warn_issues"])
    assert gate(spec, html_file=card(extra="The Why Man new-warning inherited-warning"),
                image_class="article_art")[0] == 0


def test_campaign_per_asset(gate, card, spec, campaign):
    card("nugget")
    card("untagged")
    path = campaign({"file": "nugget.png", "image_class": "nugget_card"},
                    {"file": "untagged.png"})
    code, verdict = gate(spec, campaign_file=path)
    assert code == 1
    assert verdict["passed"] == ["nugget.html"]
    assert verdict["blocked"] == [{"file": "untagged.html", "svg_child_count": 5,
                                   "issues": [MISSING_COM], "image_class": None}]
    assert verdict["image_classes"] == {"nugget.html": "nugget_card", "untagged.html": None}
    # The asset class wins; an absent asset key inherits the context class.
    code, verdict = gate(spec, campaign_file=path, image_class="article_art")
    assert code == 1
    assert verdict["image_classes"] == {"nugget.html": "nugget_card", "untagged.html": "article_art"}
    assert gate(spec, campaign_file=path, image_class="nugget_card")[0] == 0
    # A present null selects no class, rather than falling through by truthiness.
    path = campaign({"file": "nugget.png", "image_class": None}, {"file": "untagged.png"})
    code, verdict = gate(spec, campaign_file=path, image_class="nugget_card")
    assert code == 1
    assert verdict["image_classes"] == {"nugget.html": None, "untagged.html": "nugget_card"}
    assert verdict["passed"] == ["untagged.html"]


def test_preflight_forwards_class(tmp_path, card, spec, campaign, monkeypatch):
    career_home = tmp_path / "career-home"
    spec_path = career_home / "brand-amplification" / "identity" / "brand-spec.json"
    spec_path.parent.mkdir(parents=True)
    spec_path.write_text(json.dumps(spec), encoding="utf-8")
    monkeypatch.setenv("CAREER_HOME", str(career_home))
    # Keep enforcement logs local and skip only the unrelated semantic judges.
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("SKIP_LLM_JUDGES", "1")

    nugget = card("nugget")
    untagged = card("untagged")
    for html in (nugget, untagged):
        # The schema gate checks existence; image branding reads the adjacent HTML.
        html.with_suffix(".png").touch()
    path = campaign({"file": "nugget.png", "image_class": "nugget_card"},
                    {"file": "untagged.png"})
    payload = json.loads(path.read_text())
    payload.update({
        "meta": {"id": "preflight-class-test", "title": "Class forwarding",
                 "ship_date": "2026-12-14", "folder": str(tmp_path), "status": "draft"},
        "source": {}, "hub": {}, "assets": {}, "comment_cascade": {},
        "review": {key: False for key in (
            "content_reviewed", "assets_reviewed", "hashtags_reviewed",
            "formatting_reviewed", "name_tags_verified", "ready_to_publish",
        )},
    })
    path.write_text(json.dumps(payload), encoding="utf-8")

    proc = subprocess.run(
        [sys.executable,
         str(ROOT / "skills/social-distribution-engine/validate-campaign-preflight.py"),
         str(path)],
        capture_output=True, text=True, timeout=30,
    )
    assert proc.returncode in (0, 1, 2), (proc.stdout, proc.stderr)
    assert proc.stderr == "", proc.stderr
    assert "Traceback" not in proc.stdout, proc.stdout
    summary = json.loads(proc.stdout.splitlines()[-1])
    assert proc.returncode == {"pass": 0, "block": 1, "warn": 2}[summary["overall"]]
    results = {result["gate"]: result for result in summary["gates"]}
    schema = results["campaign-schema-validator"]
    assert not (schema["status"] == "block" and "image_class" in json.dumps(schema)), schema
    assert schema["status"] == "pass", schema

    # Preflight reads status, but this gate emits verdict: inspect its full receipt,
    # not the displayed WARN icon (the pre-existing mismatch is out of scope).
    verdict = results["image-brand-completeness-gate"]["detail"]
    assert verdict["verdict"] == "BLOCK", verdict
    assert verdict["files_checked"] == 2
    assert verdict["passed"] == [nugget.name]
    assert verdict["blocked"] == [{
        "file": untagged.name, "svg_child_count": 5,
        "issues": [MISSING_COM], "image_class": None,
    }]
    assert verdict["image_classes"] == {nugget.name: "nugget_card", untagged.name: None}


@pytest.mark.parametrize("outcome", ["PASS", "WARN", "BLOCK"])
def test_campaign_no_class_compat(gate, card, spec, campaign, outcome):
    del spec["image_requirements"]["by_class"]
    spec["image_requirements"]["required_in_cta"] = ["cta-token"]
    card("passed", "The Why Man cta-token")
    assets = [{"file": "passed.png"}]
    expected = {"verdict": outcome, "files_checked": 1, "passed": ["passed.html"]}
    classes = {"passed.html": None}
    if outcome in ("WARN", "BLOCK"):
        card("warned", "The Why Man")
        assets.append({"file": "warned.png"})
        expected["files_checked"] += 1
        expected["warned"] = [{"file": "warned.html", "issues": [
            "Missing recommended brand token 'cta-token'. "
            "Consider adding to signature for full contact card."
        ]}]
        classes["warned.html"] = None
    if outcome == "BLOCK":
        card("blocked", "cta-token")
        assets.append({"file": "blocked.png"})
        expected["files_checked"] += 1
        expected["blocked"] = [{"file": "blocked.html", "svg_child_count": 5, "issues": [MISSING_COM]}]
        expected["remediation"] = (
            "Fix all BLOCK issues before this campaign ships. "
            "Every image needs: (1) full brand signature (handles from brand-spec.json), "
            "(2) substantive SVG visual (≥5 elements)."
        )
        classes["blocked.html"] = None
    _, verdict = gate(spec, campaign_file=campaign(*assets))
    assert verdict.pop("image_classes") == classes
    for key in ("blocked", "warned"):
        for entry in verdict.get(key, []):
            assert entry.pop("image_class") is None
    assert verdict == expected


@pytest.mark.parametrize("class_context,expected_code", [
    ({"image_class": "nugget_card"}, 0), ({}, 1),
    ({"image_class": None}, 1), ({"image_class": ""}, 1),
    ({"image_class": 0}, 1), ({"image_class": "unknown"}, 1),
])
def test_how_forwards_image_class(tmp_path, card, spec, monkeypatch, capsys,
                                  class_context, expected_code):
    spec_path = tmp_path / "brand-spec.json"
    spec_path.write_text(json.dumps(spec))
    context_raw = json.dumps({"html_file": str(card()), "brand_spec": str(spec_path), **class_context})
    how = runpy.run_path(str(GATE / "HOW.py"))
    monkeypatch.setitem(how["main"].__globals__, "LOG_PATH", tmp_path / "enforcement.jsonl")
    monkeypatch.setattr(sys, "argv", [str(GATE / "HOW.py"), context_raw])
    real_run = subprocess.run
    forwarded = []

    def capture_run(command, **kwargs):
        forwarded.append(command[-1])
        return real_run(command, **kwargs)

    monkeypatch.setattr(subprocess, "run", capture_run)
    assert how["main"]() == expected_code
    assert forwarded == [context_raw]
    output = capsys.readouterr()
    assert output.err == ""
    assert json.loads(output.out)["image_class"] == class_context.get("image_class")


# --- jury findings (XOS-519 Stage 6) ---------------------------------------------------

@pytest.mark.parametrize("class_context", [{}, {"image_class": "nugget_card"}])
def test_empty_string_token_override(gate, card, spec, class_context):
    spec["image_requirements"]["by_class"]["nugget_card"]["required_in_all"] = [""]
    result = gate(spec, html_file=card(), **class_context)
    assert_shape_error(result, "image_requirements.by_class.nugget_card.required_in_all[0]", "non-blank string")


@pytest.mark.parametrize("bad", ["nugget_typo", ""])
def test_input_class_validated_in_campaign_mode_without_assets(gate, spec, tmp_path, bad):
    empty = tmp_path / "empty_campaign.json"
    empty.write_text(json.dumps({"spokes": []}))
    code, verdict = gate(spec, campaign_file=empty, image_class=bad)
    assert code == 1 and "image_class" in verdict["reason"]


def test_input_class_validated_when_every_asset_sets_its_own(gate, card, spec, campaign):
    card("a")
    path = campaign({"file": "a.png", "image_class": "nugget_card"})
    code, verdict = gate(spec, campaign_file=path, image_class="nugget_typo")
    assert code == 1 and "nugget_typo" in verdict["reason"]


@pytest.mark.parametrize("raw", ["null", "123", "[]", '"x"'])
def test_non_object_context_blocks_without_traceback(raw):
    proc = subprocess.run([sys.executable, str(GATE / "check.py"), raw],
                          capture_output=True, text=True, timeout=10)
    assert proc.returncode == 1 and proc.stderr == ""
    assert json.loads(proc.stdout)["verdict"] == "BLOCK"


@pytest.mark.parametrize("field", ["campaign_file", "html_file", "brand_spec"])
def test_non_string_path_blocks_without_traceback(field):
    proc = subprocess.run([sys.executable, str(GATE / "check.py"), json.dumps({field: 123})],
                          capture_output=True, text=True, timeout=10)
    assert proc.returncode == 1 and proc.stderr == ""
    assert field in json.loads(proc.stdout)["reason"]


def test_campaign_input_class_default(gate, card, spec, campaign):
    card("a")
    code, verdict = gate(spec, image_class="nugget_card", campaign_file=campaign({"file": "a.png"}))
    assert code == 0
    assert verdict["passed"] == ["a.html"]
    assert verdict["image_classes"] == {"a.html": "nugget_card"}
    # Same card with no input-level class stays strict: the pass above comes from the class.
    code, verdict = gate(spec, campaign_file=campaign({"file": "a.png"}))
    assert code == 1
    assert verdict["blocked"][0]["issues"] == [MISSING_COM]


def test_asset_null_opts_out(gate, card, spec, campaign):
    card("a")
    card("b")
    code, verdict = gate(spec, image_class="nugget_card", campaign_file=campaign(
        {"file": "a.png"}, {"file": "b.png", "image_class": None}))
    assert code == 1
    assert verdict["passed"] == ["a.html"]
    assert verdict["blocked"][0]["file"] == "b.html"
    assert verdict["blocked"][0]["image_class"] is None
    assert verdict["image_classes"] == {"a.html": "nugget_card", "b.html": None}


# --- jury round 2 (XOS-519 Stage 6, both families) -------------------------------------

def test_same_file_with_conflicting_classes_blocks(gate, card, spec, campaign):
    card("card")
    code, verdict = gate(spec, campaign_file=campaign(
        {"file": "card.png", "image_class": "nugget_card"},
        {"file": "card.png", "image_class": "typo"},
    ))
    assert code == 1
    assert any("conflicting image_class" in i for b in verdict["blocked"] for i in b["issues"])


def test_image_classes_keyed_by_path_not_basename(gate, spec, tmp_path, campaign):
    for sub in ("a", "b"):
        (tmp_path / sub).mkdir()
        (tmp_path / sub / "card.html").write_text(
            "<svg>" + "<circle/>" * 5 + "</svg>@thewhyman thewhyman.com", encoding="utf-8")
    code, verdict = gate(spec, campaign_file=campaign(
        {"file": "a/card.png", "image_class": "nugget_card"},
        {"file": "b/card.png", "image_class": None},
    ))
    assert verdict["image_classes"] == {"a/card.html": "nugget_card", "b/card.html": None}
    # The unclassed sibling must really be judged by the top-level rules (.com required).
    assert code == 1
    assert verdict["passed"] == ["card.html"]
    assert verdict["blocked"][0]["issues"] == [MISSING_COM]


@pytest.mark.parametrize("name,token", [("", "@thewhyman"), ("nugget_card", " "), ("nugget_card", "\t")])
def test_blank_class_name_or_token_blocks(gate, card, spec, name, token):
    spec["image_requirements"]["by_class"][name] = {"required_in_all": [token]}
    code, verdict = gate(spec, html_file=card())
    assert code == 1 and "image_requirements.by_class" in verdict["reason"]


@pytest.mark.parametrize("make", ["dir", "nul"])
def test_unreadable_html_file_blocks_without_traceback(spec, tmp_path, make):
    spec_path = tmp_path / "brand-spec.json"
    spec_path.write_text(json.dumps(spec))
    target = tmp_path / "t.html"
    target.mkdir()
    path = str(target) if make == "dir" else str(tmp_path / "a\x00.html")
    proc = subprocess.run([sys.executable, str(GATE / "check.py"),
                           json.dumps({"html_file": path, "brand_spec": str(spec_path)})],
                          capture_output=True, text=True, timeout=10)
    assert proc.returncode == 1 and proc.stderr == ""
    assert json.loads(proc.stdout)["verdict"] == "BLOCK"


def test_unreadable_sibling_does_not_abort_campaign(gate, card, spec, tmp_path, campaign):
    card("good")
    (tmp_path / "bad.html").mkdir()
    code, verdict = gate(spec, image_class="nugget_card", campaign_file=campaign(
        {"file": "bad.png"}, {"file": "good.png"}))
    assert code == 1
    assert verdict["passed"] == ["good.html"]
    assert any("cannot read template" in i for b in verdict["blocked"] for i in b["issues"])


def test_non_string_asset_file_blocks_without_traceback(gate, spec, tmp_path):
    for bad in (["card.png"], 123, 0, False, [], {}):
        path = tmp_path / "campaign.json"
        path.write_text(json.dumps({"spokes": [{"asset": {"file": bad}}]}))
        code, verdict = gate(spec, campaign_file=path)
        assert code == 1 and "asset.file" in verdict["reason"]


def test_unnormalized_path_cannot_dodge_conflict_check(gate, card, spec, tmp_path, campaign):
    card("card")
    (tmp_path / "sub").mkdir()
    code, verdict = gate(spec, campaign_file=campaign(
        {"file": "card.png", "image_class": "nugget_card"},
        {"file": "sub/../card.png", "image_class": "article_art"},
    ))
    assert code == 1
    assert any("conflicting image_class" in i for b in verdict["blocked"] for i in b["issues"])


def test_same_file_same_class_declared_twice_is_checked_once(gate, card, spec, campaign):
    card("card")
    code, verdict = gate(spec, image_class="nugget_card", campaign_file=campaign(
        {"file": "card.png", "image_class": "nugget_card"}, {"file": "card.png"}))
    assert code == 0
    assert verdict["passed"] == ["card.html"]
    assert verdict["files_checked"] == 1


def test_dotdot_and_absolute_spellings_are_one_file(gate, card, spec, tmp_path, campaign):
    card("card")
    code, verdict = gate(spec, campaign_file=campaign(
        {"file": "card.png", "image_class": "nugget_card"},
        {"file": str(tmp_path / ".." / tmp_path.name / "card.png"), "image_class": "article_art"},
    ))
    assert code == 1
    assert any("conflicting image_class" in i for b in verdict["blocked"] for i in b["issues"])


def test_deeply_nested_json_blocks_without_traceback():
    raw = "[" * 2000 + "0" + "]" * 2000
    proc = subprocess.run([sys.executable, str(GATE / "check.py"), raw],
                          capture_output=True, text=True, timeout=10)
    assert proc.returncode == 1 and proc.stderr == ""
    assert json.loads(proc.stdout)["verdict"] == "BLOCK"


if __name__ == "__main__":
    # CI runs every tests/test_*.py as `python3 <file>`; honour that with pytest as the runner.
    sys.exit(pytest.main([__file__, "-q"]))


# Playbook R12.6 (Anand, 2026-12-28): the 2026-12-13 nugget exemption (thewhyman.blog instead of thewhyman.com) is retired.
@pytest.mark.parametrize("dropped", ["thewhyman.com", "@thewhyman"])
def test_class_override_cannot_drop_the_canonical_domain_or_handle(gate, card, spec, dropped):
    keep = [t for t in ["@thewhyman", "thewhyman.com"] if t != dropped] + ["thewhyman.blog"]
    spec["image_requirements"]["by_class"]["nugget_card"] = {"required_in_all": keep}
    code, verdict = gate(spec, html_file=card(), image_class="nugget_card")
    assert code == 1
    assert dropped in verdict["reason"] and "R12.6" in verdict["reason"]

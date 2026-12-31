"""golden-hour-scheduling-check: playbook R8.1 (Mon-Sat, never Sunday) and R8.4 (Tue/Thu 7-9 AM PT golden slots)."""
import importlib.util
import pathlib
import zoneinfo

HOW = pathlib.Path(__file__).resolve().parent.parent / "rules" / "golden-hour-scheduling-check" / "HOW.py"
spec = importlib.util.spec_from_file_location("golden_how", HOW)
how = importlib.util.module_from_spec(spec)
spec.loader.exec_module(how)
PT = zoneinfo.ZoneInfo("America/Los_Angeles")


def findings(key, iso):
    out = []
    how._check("x", key, iso, PT, out)
    return [f["issue"] for f in out]


def test_friday_and_saturday_are_no_longer_bad_days():
    assert findings("linkedin_post", "2026-12-25T10:00:00") == []   # Friday
    assert findings("linkedin_post", "2026-12-26T10:00:00") == []   # Saturday


def test_sunday_is_always_flagged():
    for key in ("linkedin_post", "linkedin_article", "substack", "x_thread"):
        assert any("Sunday" in i for i in findings(key, "2026-12-27T08:00:00")), key


def test_tuesday_thursday_golden_window_is_7_to_9_pt():
    assert findings("linkedin_post", "2026-12-29T08:00:00") == []   # Tuesday 8:00
    assert findings("linkedin_post", "2026-12-31T07:00:00") == []   # Thursday 7:00
    assert any("outside" in i for i in findings("linkedin_post", "2026-12-29T14:00:00"))
    assert any("outside" in i for i in findings("linkedin_article", "2026-12-31T09:30:00"))


def test_other_weekdays_have_no_golden_window_check():
    assert findings("linkedin_post", "2026-12-28T15:00:00") == []   # Monday afternoon is a legitimate slot

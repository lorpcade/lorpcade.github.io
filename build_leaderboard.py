"""python3 tools/site/tests/build_leaderboard.py : the home page build and the "leaderboard" opt-in in a game's game.json.
A game with "leaderboard": true gets a trophy button and data-lb on its cabinet; one without (or with anything but true) gets neither."""
import json, re, shutil, subprocess, sys, tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]

def build(games):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "repo"
        shutil.copytree(REPO / "tools", root / "tools", ignore=shutil.ignore_patterns("__pycache__", "tests"))
        for slug, meta in games.items():
            (root / slug).mkdir()
            (root / slug / "index.html").write_text("<!doctype html><title>x</title>", encoding="utf-8")
            if meta is not None:
                (root / slug / "game.json").write_text(json.dumps(meta), encoding="utf-8")
        out = Path(tmp) / "out"
        r = subprocess.run([sys.executable, str(root / "tools" / "build_site.py"), "--out", str(out)], capture_output=True, text=True, cwd=root)
        assert r.returncode == 0, r.stdout + r.stderr
        return (out / "index.html").read_text(encoding="utf-8"), r.stdout + r.stderr

def card(html, slug):
    m = re.search(r'<li class="slot">(?:(?!</li>).)*?href="%s/"(?:(?!</li>).)*</li>' % re.escape(slug), html, re.S)
    assert m, "no cabinet for " + slug
    return m.group(0)

html, log = build({
    "with_board": {"title": "With Board", "leaderboard": True},
    "no_board": {"title": "No Board"},
    "falsy": {"title": "Falsy", "leaderboard": False},
    "stringy": {"title": "Stringy", "leaderboard": "true"},
    "no_json": None,
})
on = card(html, "with_board")
assert 'class="lb"' in on and 'data-lb="1"' in on and 'data-slug="with_board"' in on and 'data-title="With Board"' in on, on
assert 'aria-label="Leaderboard for With Board"' in on and "<svg" in on
for slug in ("no_board", "falsy", "stringy", "no_json"):
    c = card(html, slug)
    assert 'class="lb"' not in c and "data-lb" not in c, slug + ": " + c
assert html.count('class="lb"') == 1, "exactly one trophy on the page"
assert 'id="lbDlg"' in html and 'id="lbShare"' in html, "the dialog is on the page"
assert "leaderboard" not in log.lower().replace("leaderboards", "") or "ignoring" not in log, "'leaderboard' is a known game.json key: " + log
print("build_leaderboard.py: all passed")

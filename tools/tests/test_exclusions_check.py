import json
from pathlib import Path

import exclusions_check

PLANTED = "Import from Pinterest"


def write_messages(root: Path, messages: dict[str, str]) -> Path:
    path = root / "extension/src/_locales/en/messages.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({k: {"message": v} for k, v in messages.items()}))
    return path


def test_planted_string_fails_then_passes_once_removed(tmp_path, capsys):
    write_messages(tmp_path, {"save": "Save", "planted": PLANTED})
    assert exclusions_check.main(["--root", str(tmp_path)]) == 1
    assert PLANTED in capsys.readouterr().err

    write_messages(tmp_path, {"save": "Save"})
    assert exclusions_check.main(["--root", str(tmp_path)]) == 0


def test_web_catalog(tmp_path):
    path = tmp_path / "web/src/messages/en.json"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"save": "Save", "search.ask": "Ask your library"}))
    assert exclusions_check.check(tmp_path) == [
        'web/src/messages/en.json: search.ask: "Ask your library" contains "ask your library"'
    ]


def test_xcstrings_keys_and_values(tmp_path):
    path = tmp_path / "apple/SaverMac/Localizable.xcstrings"
    path.parent.mkdir(parents=True)
    unit = {"stringUnit": {"state": "translated", "value": "Semantic search"}}
    catalog = {"sourceLanguage": "en", "strings": {"find": {"localizations": {"en": unit}}}}
    path.write_text(json.dumps(catalog))
    assert exclusions_check.check(tmp_path) == [
        'apple/SaverMac/Localizable.xcstrings: find: "Semantic search" contains "semantic"'
    ]


def test_rev06_allows_labeled_ai_features(tmp_path):
    write_messages(
        tmp_path,
        {
            "chat": "Open chat",
            "research": "Research report (AI opinion)",
            "tag": "Suggest attributes",
        },
    )
    assert exclusions_check.check(tmp_path) == []


def test_every_string_table_but_not_build_output(tmp_path):
    unit = {"stringUnit": {"state": "translated", "value": "Ask your library"}}
    strings = {"ask": {"localizations": {"en": unit}}}
    catalog = json.dumps({"sourceLanguage": "en", "strings": strings})
    for rel in [
        "apple/SaverMac/Settings/Settings.xcstrings",
        "apple/Packages/SaverCore/.build/checkouts/Dep/Localizable.xcstrings",
        "apple/x/DerivedData/Saver/Build/Feature.xcstrings",
        "apple/node_modules/pkg/Feature.xcstrings",
    ]:
        path = tmp_path / rel
        path.parent.mkdir(parents=True)
        path.write_text(catalog)
    for rel in [
        "extension/src/node_modules/pkg/page.html",
        "extension/src/adapters/fixtures/hibid/timed_lot/page.html",
    ]:
        html = tmp_path / rel
        html.parent.mkdir(parents=True)
        html.write_text("<p>Ask your library</p>")
    expected = '"Ask your library" contains "ask your library"'
    assert exclusions_check.check(tmp_path) == [
        f"apple/SaverMac/Settings/Settings.xcstrings: ask: {expected}"
    ]


def test_html_text_and_attributes_but_not_scripts(tmp_path):
    path = tmp_path / "extension/src/popup/popup.html"
    path.parent.mkdir(parents=True)
    path.write_text(
        '<button title="Import from Pinterest">Save</button>'
        "<script>const pinterest = 1;</script><p>Semantic search</p>"
    )
    problems = exclusions_check.check(tmp_path)
    assert [p.rsplit(" ", 1)[1] for p in problems] == ['"Pinterest"', '"semantic"']


def test_allowlist_masks_phrase(tmp_path):
    write_messages(tmp_path, {"place": "Pinterest-style grid"})
    assert len(exclusions_check.check(tmp_path)) == 1
    allowlist = tmp_path / exclusions_check.ALLOWLIST
    allowlist.parent.mkdir(parents=True)
    allowlist.write_text("# comment\npinterest-style\n")
    assert exclusions_check.check(tmp_path) == []


def test_repository_passes():
    assert exclusions_check.check(Path(exclusions_check.__file__).resolve().parent.parent) == []

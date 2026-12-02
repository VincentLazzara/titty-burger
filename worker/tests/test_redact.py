"""Log redaction (WP-0.12): the rules are the shared fixture's, and no log line has content."""

import json
import logging
from pathlib import Path

import pytest
from saver_worker import redact
from saver_worker.jobs import log_event
from saver_worker.main import JsonFormatter, setup_logging

FIXTURE = json.loads(
    (Path(__file__).parents[2] / "tools/fixtures/log-redaction-cases.json").read_text("utf-8")
)


def test_rules_are_the_rules_of_the_fixture():
    assert list(redact.KEY_WORDS) == FIXTURE["key_words"]
    assert redact.MAX_CHARS == FIXTURE["max_chars"]
    assert [list(rule) for rule in redact.RULES] == [
        [r["name"], r["pattern"], r["flags"], r["replace"]] for r in FIXTURE["rules"]
    ]


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda c: c["name"])
def test_fixture_case(case):
    assert redact.redact_field(case["key"], case["value"]) == case["expect"]


def test_nested_fields_and_headers_are_redacted():
    out = redact.redact_fields(
        {
            "headers": {"Authorization": "Bearer abc.def.ghi", "apikey": "k", "accept": "json"},
            "urls": ["https://a.example/x", "plain"],
            "queues": {"polish": {"length": 2}},
            "obj": object(),
        }
    )
    assert out == {
        "headers": {"Authorization": "[redacted]", "apikey": "[redacted]", "accept": "json"},
        "urls": "[redacted]",
        "queues": {"polish": {"length": 2}},
        "obj": "[omitted]",
    }


def test_traceback_keeps_its_length():
    text = "File x.py, line 1, in run\n" * 40
    assert redact.redact_field("traceback", text) == text


def format_line(event: str, **fields) -> str:
    record = logging.LogRecord("saver_worker", logging.WARNING, __file__, 1, event, (), None)
    record.fields = fields
    return JsonFormatter().format(record)


def test_a_log_line_has_no_url_title_or_token():
    line = format_line(
        "job_failed for https://shop.example.com/lamp",
        item_id="item-1",
        title="Blue lamp",
        source_url="https://shop.example.com/lamp",
        detail="GET https://shop.example.com/lamp gave 500, Authorization: Bearer abc.def.ghi",
        status=500,
    )
    for secret in ("Blue lamp", "shop.example.com", "abc.def"):
        assert secret not in line
    assert json.loads(line)["item_id"] == "item-1"
    assert json.loads(line)["status"] == 500


def test_log_event_output_is_redacted(capsys):
    root = logging.getLogger()
    handlers, level = root.handlers[:], root.level
    try:
        setup_logging("INFO")
        log_event(logging.INFO, "handler_note", note="my private note", code="x")
    finally:
        root.handlers[:] = handlers
        root.setLevel(level)
    [line] = [json.loads(x) for x in capsys.readouterr().out.splitlines() if x]
    assert line["note"] == "[redacted]" and line["code"] == "x"

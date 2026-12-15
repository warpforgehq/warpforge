"""Offline checks for exporting, replaying and scoring paired runs."""
from contextlib import redirect_stderr, redirect_stdout
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import codex_cli
from harness import HERE, prefixes, rust_text
from mock_mcp import validate
from run import arguments, select_cases, summarize
from suite import CASES


class Harness(unittest.TestCase):
    def test_agent_defaults_and_explicit_models(self):
        codex = arguments([])
        self.assertEqual((codex.agent, codex.model), ("codex", "gpt-6-luna"))
        claude = arguments(["--agent", "claude"])
        self.assertEqual(claude.model, "opus")
        self.assertFalse(claude.live)
        self.assertEqual(arguments(["--agent", "claude", "--model", "sonnet"]).model, "sonnet")

    def test_default_selection_is_core_and_list_shows_all(self):
        default = select_cases(arguments([]))
        self.assertEqual(len(default), 10)
        self.assertTrue(all(CASES[key]["group"] == "core" for key in default))
        self.assertEqual(select_cases(arguments(["--list"])), list(CASES))
        self.assertEqual(select_cases(arguments(["--list", "--group", "core"])), default)
        self.assertEqual(select_cases(arguments(["--group", "all"])), list(CASES))
        explicit = select_cases(arguments(["--case", "workflow_factory_pr"]))
        self.assertEqual(explicit, ["workflow_factory_pr"])
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            arguments(["--case", "workflow_factory_pr", "--group", "all"])

    def test_codex_still_requires_matching_server_trace(self):
        events = [
            {"type": "item.completed", "item": {"type": "mcp_tool_call", "server": "warpforge",
                                               "tool": "list_agents"}},
            {"type": "item.completed", "item": {"type": "agent_message", "text": "No agents."}},
            {"type": "turn.completed", "usage": {"output_tokens": 3}},
        ]
        with self.assertRaises(RuntimeError):
            codex_cli.parse(events, [])
        self.assertEqual(codex_cli.parse(events, [{"name": "list_agents"}]), {"output_tokens": 3})

    def test_baseline_changes_only_the_two_blocks(self):
        fixture = {
            "single": {"prefix": "runtime / visuals"},
            "orchestrator": {"prefix": "lead / roster / runtime / visuals"},
            "blocks": {"ORCHESTRATOR_SYSTEM": "lead", "RUNTIME_MCP_SYSTEM": "runtime"},
        }
        source = 'const ORCHESTRATOR_SYSTEM: &str = "lead"; const RUNTIME_MCP_SYSTEM: &str = "runtime";'
        with patch("harness.git", return_value=source.replace("lead", "old").replace("runtime", "logs")), \
                patch.object(Path, "read_text", return_value=source):
            before = prefixes(fixture, "revision")["baseline"]
        self.assertEqual(before["single"], "logs / visuals")
        self.assertEqual(before["orchestrator"], "old / roster / logs / visuals")

    def test_unsupported_source_format_is_an_error(self):
        with self.assertRaises(ValueError):
            rust_text('const GUIDE: &str = include_str!("other");', "GUIDE")

    def test_server_records_invalid_call_even_if_the_next_one_succeeds(self):
        schema = {"type": "object", "required": ["enabled"],
                  "properties": {"enabled": {"type": "boolean"}}}
        fixture = {"tools": [{"name": "toggle", "inputSchema": schema}], "replies": {"toggle": "OK"}}
        messages = [
            {"method": "initialize", "params": {"protocolVersion": "2024-11-05"}},
            {"method": "tools/list"},
            {"method": "tools/call", "params": {"name": "toggle", "arguments": {"enabled": 1}}},
            {"method": "tools/call", "params": {"name": "toggle", "arguments": {"enabled": True}}},
        ]
        lines = "".join(json.dumps(dict(id=i, jsonrpc="2.0", **m)) + "\n" for i, m in enumerate(messages))
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory / "fixture.json").write_text(json.dumps(fixture))
            output = subprocess.check_output(
                [sys.executable, "-B", str(HERE / "mock_mcp.py"), tmp], input=lines, text=True)
            calls = [json.loads(line) for line in (directory / "calls.jsonl").read_text().splitlines()]
        responses = [json.loads(line)["result"] for line in output.splitlines()]
        self.assertEqual(responses[1]["tools"], fixture["tools"])
        self.assertEqual([r["isError"] for r in responses[2:]], [True, False])
        self.assertTrue(calls[0]["errors"])
        self.assertFalse(calls[1]["errors"])

    def test_array_entries_and_unexpected_arguments(self):
        schema = {"type": "object", "required": ["numbers"],
                  "properties": {"numbers": {"type": "array", "items": {"type": "integer"}}}}
        self.assertEqual(len(validate(schema, {"numbers": [1, "2"], "extra": False})), 2)
        self.assertTrue(validate(schema, {}))

    def test_incomplete_pairs_do_not_count_as_regressions_or_successes(self):
        rows = [dict(case="A", sample=1, variant="baseline", status="pass"),
                dict(case="A", sample=1, variant="current", status="error")]
        with redirect_stdout(io.StringIO()) as out:
            self.assertEqual(summarize(rows, ["baseline", "current"]), 2)
        self.assertIn("regressions none", out.getvalue())
        rows[-1]["status"] = "fail"
        with redirect_stdout(io.StringIO()) as out:
            self.assertEqual(summarize(rows, ["baseline", "current"]), 1)
        self.assertIn("regressions A#1", out.getvalue())

"""Offline checks for the Claude CLI adapter; nothing here starts claude."""
import json
from pathlib import Path
import sys
import unittest

import claude_cli
from claude_cli import command, parse

MODEL = "claude-opus-5-5-20261201"


def init(**overrides):
    event = {"type": "system", "subtype": "init", "model": "claude-opus-5-5",
             "tools": ["ToolSearch", "mcp__warpforge__list_agents"],
             "mcp_servers": [{"name": "warpforge", "status": "connected"}]}
    return dict(event, **overrides)


def assistant(*blocks, model=MODEL, **extra):
    message = {"id": "msg_1", "role": "assistant", "model": model, "content": list(blocks)}
    return dict({"type": "assistant", "message": message, "parent_tool_use_id": None}, **extra)


def tool_use(name, tool_id, **arguments):
    return {"type": "tool_use", "id": tool_id, "name": name, "input": arguments}


def text(value):
    return {"type": "text", "text": value}


def result(**overrides):
    event = {"type": "result", "subtype": "success", "is_error": False, "result": "Done.",
             "num_turns": 3, "total_cost_usd": 0.0123, "permission_denials": [],
             "usage": {"input_tokens": 12, "output_tokens": 40, "cache_read_input_tokens": 900,
                       "cache_creation_input_tokens": 300, "service_tier": "standard",
                       "server_tool_use": {"web_search_requests": 0}}}
    return dict(event, **overrides)


def turn(*middle, end=None):
    return [init(), *middle, assistant(text("Done.")), end or result()]


LIST = tool_use("mcp__warpforge__list_agents", "toolu_2", project="warpforge")
RECORDED = [{"name": "list_agents", "arguments": {"project": "warpforge"}, "errors": []}]


def value(argv, flag):
    return argv[argv.index(flag) + 1]


class Command(unittest.TestCase):
    def setUp(self):
        self.directory = Path("/tmp/wf-eval-abc")
        self.argv = command(self.directory, "opus")

    def test_runs_print_mode_with_streamed_json_and_low_effort(self):
        self.assertEqual(self.argv[:2], ["claude", "-p"])
        self.assertEqual(value(self.argv, "--output-format"), "stream-json")
        self.assertEqual(value(self.argv, "--effort"), "low")
        self.assertEqual(value(self.argv, "--model"), "opus")
        for flag in ["--verbose", "--no-session-persistence", "--strict-mcp-config",
                     "--disable-slash-commands"]:
            self.assertIn(flag, self.argv)

    def test_only_the_mock_server_is_reachable(self):
        self.assertEqual(value(self.argv, "--tools"), "")
        self.assertEqual(value(self.argv, "--allowedTools"), "mcp__warpforge")
        self.assertEqual(value(self.argv, "--permission-mode"), "dontAsk")
        self.assertEqual(value(self.argv, "--setting-sources"), "")
        self.assertEqual(json.loads(value(self.argv, "--settings")), {"disableAllHooks": True})
        self.assertNotIn("--bare", self.argv)

    def test_mcp_config_starts_the_sibling_mock_for_this_turn(self):
        servers = json.loads(value(self.argv, "--mcp-config"))["mcpServers"]
        self.assertEqual(list(servers), ["warpforge"])
        server = servers["warpforge"]
        self.assertEqual(server["command"], sys.executable)
        flag, script, directory = server["args"]
        self.assertEqual(flag, "-B")
        self.assertTrue(Path(script).is_absolute())
        self.assertEqual(Path(script), Path(claude_cli.__file__).resolve().parent / "mock_mcp.py")
        self.assertTrue(Path(script).exists())
        self.assertEqual(directory, str(self.directory))

    def test_prompt_comes_from_stdin_not_a_variadic_option(self):
        for flag in ["--tools", "--mcp-config", "--allowedTools"]:
            self.assertTrue(self.argv[self.argv.index(flag) + 2].startswith("--"), flag)
        self.assertTrue(self.argv[-1].startswith("--"))


class Parse(unittest.TestCase):
    def assertInfra(self, events, calls, fragment):
        with self.assertRaises(RuntimeError) as caught:
            parse(events, calls)
        self.assertIn(fragment, str(caught.exception))

    def test_successful_turn_returns_usage_and_answering_model(self):
        events = turn(assistant(tool_use("ToolSearch", "toolu_1", query="select:list_agents")),
                      assistant(LIST))
        self.assertEqual(parse(events, RECORDED), {
            "input_tokens": 12, "output_tokens": 40, "cache_read_input_tokens": 900,
            "cache_creation_input_tokens": 300, "total_cost_usd": 0.0123, "num_turns": 3,
            "model": MODEL,
        })

    def test_model_falls_back_to_the_session_model(self):
        events = [init(), assistant(text("Rebase keeps history linear."), model=None), result()]
        self.assertEqual(parse(events, [])["model"], "claude-opus-5-5")

    def test_turn_without_tools_passes(self):
        self.assertIn("output_tokens", parse(turn(), []))

    def test_a_block_repeated_across_events_counts_once(self):
        self.assertEqual(parse(turn(assistant(LIST), assistant(LIST)), RECORDED)["num_turns"], 3)

    def test_parallel_calls_may_reach_the_server_in_any_order(self):
        logs = tool_use("mcp__warpforge__list_runtime", "toolu_3")
        recorded = [{"name": "list_runtime", "arguments": {}}] + RECORDED
        self.assertEqual(parse(turn(assistant(LIST, logs)), recorded)["model"], MODEL)

    def test_trace_mismatch_is_an_infra_error(self):
        other_args = [dict(RECORDED[0], arguments={"project": "vision"})]
        for events, calls in [(turn(assistant(LIST)), []), (turn(), RECORDED),
                              (turn(assistant(LIST)), other_args),
                              (turn(assistant(LIST)), RECORDED * 2)]:
            with self.subTest(calls=calls):
                self.assertInfra(events, calls, "disagree")

    def test_tools_outside_the_mock_server_are_rejected(self):
        blocks = [tool_use("Bash", "toolu_9", command="ls"),
                  tool_use("mcp__github__create_issue", "toolu_9", title="x"),
                  tool_use("ListMcpResourcesTool", "toolu_9"),
                  {"type": "server_tool_use", "id": "srvtoolu_9", "name": "web_search"}]
        for block in blocks:
            with self.subTest(block["name"]):
                self.assertInfra(turn(assistant(block)), [], "unauthorized")

    def test_session_surface_must_be_only_the_mock_server(self):
        github = {"name": "github", "status": "connected"}
        cases = [
            (init(mcp_servers=[{"name": "warpforge", "status": "connected"}, github]),
             "other MCP servers"),
            (init(mcp_servers=[{"name": "warpforge", "status": "failed"}]), "is failed"),
            (init(mcp_servers=[]), "is missing"),
            (init(tools=["ToolSearch", "Bash", "mcp__warpforge__list_agents"]), "['Bash']"),
            (init(tools=["mcp__github__create_issue"]), "outside the mock server"),
        ]
        for event, fragment in cases:
            with self.subTest(fragment):
                self.assertInfra([event, assistant(text("Done.")), result()], [], fragment)
        self.assertInfra([assistant(text("Done.")), result()], [], "did not report")

    def test_permission_denials_are_rejected(self):
        denied = result(permission_denials=[{"tool_name": "mcp__warpforge__service_restart",
                                             "tool_use_id": "toolu_4", "tool_input": {}}])
        self.assertInfra(turn(end=denied), [], "permission denied")

    def test_api_errors_raise(self):
        events = [init(), assistant(text("API Error: 529 Overloaded"), model="<synthetic>",
                                    error="server_error"),
                  result(is_error=True, result="API Error: 529 Overloaded")]
        self.assertInfra(events, [], "API Error: 529")

    def test_only_a_final_successful_result_counts(self):
        cases = [
            (result(subtype="error_max_turns", is_error=True, result=None,
                    errors=["Reached maximum number of turns"]), "maximum number of turns"),
            (result(is_error=True, result="Invalid API key"), "Invalid API key"),
            (result(result="  "), "no final response"),
        ]
        for end, fragment in cases:
            with self.subTest(fragment):
                self.assertInfra(turn(end=end), [], fragment)
        self.assertInfra([init(), assistant(text("Done."))], [], "without a result")

    def test_malformed_events_are_infra_errors_not_crashes(self):
        self.assertInfra([init(), {"type": "assistant"}, result()], [], "event shape")
        self.assertInfra([init(mcp_servers=[{"status": "connected"}]), result()], [], "event shape")


if __name__ == "__main__":
    unittest.main()

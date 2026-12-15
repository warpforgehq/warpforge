"""Offline checks for OpenCode isolation, attempted calls and session continuity."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from harness import run_sequence, well_formed
import opencode_cli as oc
from run import arguments
from scenario import turn
from suite import CASES, score


def event(kind, **part):
    return {"type": kind, "sessionID": "ses_demo", "part": part}


class OpenCode(unittest.TestCase):
    def setUp(self):
        self.events = [
            event("tool_use", tool="warpforge_runner_status", state={"input": {"runs": True}}),
            event("step_finish", reason="tool-calls", cost=0.01, tokens={"output": 32}),
            event("text", text="All done."),
            event("step_finish", reason="stop", cost=0.02),
        ]
        self.calls = [{"name": "runner_status", "arguments": {"runs": True}}]

    def test_isolated_config_and_default_model(self):
        model = arguments(["--agent", "opencode"]).model
        self.assertEqual(model, "opencode-go/deepseek-v4.1-flash")
        path = Path("/tmp/wf-eval-test")
        with patch.dict("os.environ", {"OPENCODE_CONFIG": "/other", "OPENCODE_DB": "other"}):
            env = oc.environment(path)
        self.assertNotIn("OPENCODE_CONFIG", env)
        self.assertNotIn("OPENCODE_DB", env)
        self.assertEqual(env["PWD"], str(path))
        config = json.loads(env["OPENCODE_CONFIG_CONTENT"])
        self.assertEqual(config["permission"], {"*": "deny", "warpforge_*": "allow"})
        self.assertEqual(list(config["mcp"]), ["warpforge"])
        self.assertEqual(config["mcp"]["warpforge"]["command"][-1], str(path))
        cmd = oc.command(path, model)
        self.assertIn("--pure", cmd)
        self.assertEqual(cmd[cmd.index("--dir") + 1], str(path))
        self.assertEqual(cmd[cmd.index("--title") + 1], path.name)
        self.assertEqual(oc.command(path, model, "ses_demo")[-2:], ["--session", "ses_demo"])

    def test_parse_steps(self):
        parsed = oc.parse(self.events, self.calls)
        self.assertAlmostEqual(parsed["cost"], 0.03)
        self.assertEqual(parsed["steps"][0], {"output": 32})
        self.assertEqual(parsed["session"], "ses_demo")

    def test_reject_partial_or_mismatched_traces(self):
        for events, calls in [
            (self.events, []),
            (self.events, [dict(self.calls[0], arguments={"runs": False})]),
            (self.events[:-1], self.calls),
            ([self.events[-1]], []),
            ([event("tool_use", tool="bash", state={"status": "completed", "input": {}})] + self.events,
             self.calls),
            ([event("tool_use", tool="warpforge_stop_agent", state={"status": "error", "error": "boom"})]
             + self.events, self.calls),
            ([dict(event("text"), sessionID="other")] + self.events, self.calls),
        ]:
            with self.subTest(events=events), self.assertRaises(RuntimeError):
                oc.parse(events, calls)

    def test_explicit_refusals_without_server_calls_fail_the_scenario(self):
        denied = ("The user has specified a rule which prevents you from using this specific tool call. "
                  "Here are some of the relevant rules [secret ruleset]")
        invalid = "The warpforge_spawn_agent tool was called with invalid arguments: missing task."
        for tool, error, reason in [
            ("bash", denied, "permission denied"),
            ("warpforge_spawn_agent", invalid, "invalid arguments"),
            ("warpforge_spawn_agent", "rejected permission to use this specific tool call",
             "permission denied"),
            ("warpforge_spawn_agent", "invalid input for tool warpforge_spawn_agent", "invalid arguments"),
            ("warpforge_spawn_agent", "Permission denied", "permission denied"),
            ("warpforge_spawn_agent", "Invalid arguments", "invalid arguments"),
        ]:
            with self.subTest(tool=tool, error=error):
                calls = []
                refused = event("tool_use", tool=tool, state={"status": "error", "error": error,
                                                              "input": {"agent": "codex"}})
                oc.parse([refused] + self.events[-2:], calls)
                self.assertEqual(calls[0]["name"], tool.removeprefix("warpforge_"))
                self.assertEqual(calls[0]["errors"], [f"{calls[0]['name']} attempt refused by OpenCode: {reason}"])
                self.assertTrue(score(CASES["no_tool_discussion"], [calls]))

    def test_generic_errors_are_not_treated_as_refusals(self):
        for error in ["Permission denied: secret context", "Invalid arguments: missing task",
                      "permission error", "schema validation failed"]:
            with self.subTest(error=error):
                refused = event("tool_use", tool="warpforge_spawn_agent",
                                state={"status": "error", "error": error, "input": {"agent": "codex"}})
                with self.assertRaises(RuntimeError):
                    oc.parse([refused] + self.events[-2:], [])

    def test_duplicate_refusal_and_success_grade_refusal_once_any_order(self):
        args = {"agent": "codex"}
        success = event("tool_use", tool="warpforge_spawn_agent",
                        state={"status": "completed", "input": args})
        refused = event("tool_use", tool="warpforge_spawn_agent",
                        state={"status": "error", "error": "Permission denied", "input": args})
        for order in ([refused, success], [success, refused]):
            with self.subTest(order=order):
                calls = [{"name": "spawn_agent", "arguments": args}]
                oc.parse(order + self.events[-2:], calls)
                failures = [c for c in calls if c.get("errors")]
                self.assertEqual(len(failures), 1)
                self.assertEqual(failures[0]["errors"],
                                 ["spawn_agent attempt refused by OpenCode: permission denied"])

    def test_unexplained_duplicate_attempts_stay_infrastructure_errors(self):
        args = {"agent": "codex"}
        success = event("tool_use", tool="warpforge_spawn_agent",
                        state={"status": "completed", "input": args})
        refused = event("tool_use", tool="warpforge_spawn_agent",
                        state={"status": "error", "error": "Permission denied", "input": args})
        for events in ([success, success], [refused, success, success]):
            with self.subTest(events=events):
                with self.assertRaises(RuntimeError):
                    oc.parse(events + self.events[-2:],
                             [{"name": "spawn_agent", "arguments": args}])

    def test_refusal_text_on_a_call_the_mock_received_is_an_ordinary_call(self):
        calls = [dict(self.calls[0], errors=["arguments.runs: expected boolean"])]
        state = {"status": "error", "input": {"runs": True}, "error": "Invalid input for tool runner_status"}
        oc.parse([event("tool_use", tool="warpforge_runner_status", state=state)] + self.events[-2:], calls)
        self.assertEqual(len(calls), 1)

    def test_malformed_events_are_rejected(self):
        for agent, bad in [
            ("opencode", event("tool_use", tool="warpforge_runner_status")),
            ("opencode", {"type": "text", "part": "x"}),
            ("codex", {"type": "item.completed", "item": {"type": "agent_message"}}),
            ("claude", {"type": 3}),
        ]:
            with self.subTest(bad=bad):
                self.assertFalse(well_formed(agent, bad))
        self.assertTrue(all(well_formed("opencode", e) for e in self.events))

    def test_provider_error_does_not_log_private_details(self):
        with self.assertRaisesRegex(RuntimeError, "401") as error:
            oc.parse([{"type": "error", "error": {"data": {"message": "secret", "statusCode": 401}}}], [])
        self.assertNotIn("secret", str(error.exception))

    @patch("opencode_cli.subprocess.run")
    def test_cleanup_is_scoped_to_the_session_we_created(self, run):
        with tempfile.TemporaryDirectory(prefix="wf-eval-") as tmp:
            directory = Path(tmp)
            run.return_value.returncode = 0
            own = dict(id="ses_1", title=directory.name, directory=tmp)
            run.return_value.stdout = json.dumps([dict(own, id="ses_2", title="other"), own])
            oc.cleanup(directory)
            self.assertEqual(run.call_count, 2)
            self.assertIn("ses_1", run.call_args.args[0])
            run.reset_mock()
            run.return_value.stdout = json.dumps([dict(own, directory="/tmp/other")])
            with self.assertRaises(RuntimeError):
                oc.cleanup(directory)
            self.assertEqual(run.call_count, 1)

    @patch("opencode_cli.cleanup")
    @patch("harness.invoke")
    def test_native_session_and_cleanup_even_when_session_changes(self, invoke, cleanup):
        invoke.side_effect = [([], {"session": name}, "") for name in ("ses_1", "ses_2")]
        with self.assertRaisesRegex(RuntimeError, "switched"):
            run_sequence("prefix", [], [turn("one"), turn("two")], "provider/model", 1, "opencode", False)
        first, second = [c.args for c in invoke.call_args_list]
        self.assertEqual((first[1], first[-1]), ("prefix", None))
        self.assertEqual((second[1], second[-1]), ("", "ses_1"))
        self.assertEqual(first[0], second[0])
        cleanup.assert_called_once_with(first[0])

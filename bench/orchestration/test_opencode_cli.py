"""Offline checks for OpenCode isolation, attempted calls and session continuity."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from harness import run_sequence
import opencode_cli as oc
from run import arguments
from scenario import turn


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
            ([event("tool_use", tool="bash")] + self.events, self.calls),
            ([dict(event("text"), sessionID="other")] + self.events, self.calls),
        ]:
            with self.subTest(events=events), self.assertRaises(RuntimeError):
                oc.parse(events, calls)

    def test_explicit_rejections_are_graded_even_without_server_calls(self):
        for tool, error in [("bash", "Permission denied"), ("warpforge_spawn_agent", "Invalid arguments")]:
            calls = []
            rejected = event("tool_use", tool=tool, state={"status": "error", "error": error})
            oc.parse([rejected] + self.events[-2:], calls)
            self.assertTrue(calls[0]["errors"])
            self.assertEqual(calls[0]["name"], tool.removeprefix("warpforge_"))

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

"""Text simulations should stay distinguishable from executed MCP traces."""
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from cases import CASES, grade
from harness import run_turn
from simulation import command, simulate


def plan(name, args, done=True, model="opus"):
    return {"calls": [{"name": name, "arguments": args}], "done": done}, model, {}


class Simulation(unittest.TestCase):
    def test_text_only_does_not_connect_a_server(self):
        argv = command("opus")
        self.assertIn("--strict-mcp-config", argv)
        self.assertNotIn("--mcp-config", argv)
        self.assertEqual(argv[argv.index("--tools") + 1], "")

    @patch("simulation.predict")
    def test_reply_only_visible_after_its_lookup(self, predict):
        case_id = "followup_existing_child"
        tools = [{"name": name, "inputSchema": {"type": "object"}}
                 for name in ("list_agents", "message_agent")]
        predict.side_effect = [
            plan("list_agents", {}, done=False),
            plan("message_agent", {"task_id": "task-7f3a2c", "message": "Return total too"}),
        ]
        calls, usage = simulate(Path("."), "lead", tools, CASES[case_id], "opus", 30)
        first, second = [args.args[2] for args in predict.call_args_list]
        self.assertNotIn("task-7f3a2c", first)
        self.assertIn("task-7f3a2c", second)
        self.assertNotIn("Message sent to sub-agent", second)
        self.assertEqual(grade(case_id, calls), [])
        self.assertEqual(len(usage["rounds"]), 2)

    @patch("simulation.predict")
    def test_unknown_tool_and_wrong_type_count_against_model(self, predict):
        tools = [{"name": "spawn_workflow", "inputSchema": {
            "properties": {"pull_request": {"type": "boolean"}}}}]
        predict.side_effect = [
            plan("invented", {}, done=False),
            plan("spawn_workflow", {"pull_request": "true"}),
        ]
        calls, _ = simulate(Path("."), "lead", tools, CASES["workflow_factory_pr"], "opus", 30)
        self.assertTrue(all(call["errors"] for call in calls))

    @patch("simulation.subprocess.run")
    def test_missing_structured_decision_cannot_pass_no_tool_case(self, run):
        run.return_value.returncode = 0
        run.return_value.stdout = json.dumps({"subtype": "success", "result": "OK"})
        with self.assertRaisesRegex(RuntimeError, "No simulated decision"):
            run_turn("", [], CASES["no_tool_discussion"], "opus", 30, "claude", True)

    @patch("harness.simulate")
    @patch("harness.subprocess.Popen")
    def test_policy_denial_never_falls_back_to_simulation(self, popen, simulate_mock):
        process = popen.return_value.__enter__.return_value
        process.returncode = 0
        process.communicate.return_value = ("", "MCP server blocked by enterprise policy: warpforge")
        with self.assertRaisesRegex(RuntimeError, "policy blocked"):
            run_turn("", [], CASES["no_tool_discussion"], "opus", 30, "claude")
        simulate_mock.assert_not_called()

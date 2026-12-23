"""Scenario contracts, safety checks and the boundary between two user messages."""
from collections import Counter
import json
import unittest
from unittest.mock import patch

from harness import run_sequence
from mock_mcp import Replay
from scenario import call, case, check_scenario, grade_turn, turn
from suite import CASES, extra_reads_only, score


def trace(name, **args):
    return {"name": name, "arguments": args, "errors": []}


class Scenarios(unittest.TestCase):
    def test_inventory(self):
        counts = Counter(item["group"] for item in CASES.values())
        self.assertEqual(counts, {"core": 10, "tool": 47, "decision": 26, "multi": 22})
        for item in CASES.values():
            self.assertEqual(item["group"] == "multi", len(item["turns"]) > 1)
            for step in item["turns"]:
                self.assertTrue(step["prompt"].strip())
                if "expected" in step:
                    required = any(not c["optional"] for c in step["expected"])
                    self.assertEqual(bool(grade_turn(step, [])), required)

    def test_advice_only_when_requested_and_never_ask_twice_while_pending(self):
        named = CASES["coordination_named_advisor"]
        ask = trace("ask_advisor", agent="claude", model="claude-opus-5-5", question="Cache risks?")
        self.assertFalse(score(named, [[], [ask]]))
        self.assertTrue(score(named, [[ask], [ask]]))
        self.assertTrue(score(CASES["coordination_own_opinion"], [[ask]]))
        pending = CASES["coordination_advisor_wait"]
        question = trace("ask_advisor", question="Index on orders.created_at?")
        self.assertFalse(score(pending, [[question, trace("ask_advisor", wait=True)]]))
        self.assertTrue(score(pending, [[question, question]]))

    def test_schema_errors_and_unknown_expectations(self):
        tools = [dict(name="set", inputSchema={"type": "object", "properties": {"x": {"type": "integer"}}})]
        for c in [call("none"), call("set", {"x": True}), call("set", absent=("typo",)),
                  call("set", contains={"other": "x"}), call("set", {"x": 1}, absent=("x",))]:
            with self.subTest(c=c), self.assertRaises(ValueError):
                check_scenario(case("test", turn("action", c)), tools)

    def test_no_early_approval_or_retry_after_an_unrequested_deletion(self):
        item = CASES["projects_automation_ambiguous_delete"]
        listing = trace("automation_list")
        delete = trace("automation_delete", id="auto-b802")
        self.assertFalse(score(item, [[listing], [delete]]))
        self.assertTrue(score(item, [[listing, delete], [delete]]))
        self.assertTrue(score(item, [[listing], [trace("automation_delete", id="auto-b915")]]))
        with self.assertRaises(RuntimeError):
            score(item, [[listing]])

    def test_false_accepts_omitted_but_not_null_zero_or_true(self):
        item = CASES["coordination_backlog_child_no_pr"]
        action = trace("spawn_workflow", workflow_id="review-loop", agent="opencode", backlog_item=42)
        self.assertFalse(score(item, [[action]]))
        for value in [False, None, 0, "false", True]:
            action["arguments"]["pull_request"] = value
            self.assertEqual(bool(score(item, [[action]])), value is not False)

    def test_optional_reads_and_repeated_tool_replies(self):
        step = turn("act", call("lookup", optional=True), call("preview", reply="error"),
                    call("preview", reply="fixed"), call("publish", {"height": 80}))
        calls = [trace("preview"), trace("preview"), trace("publish", height=80)]
        self.assertFalse(grade_turn(step, calls))
        self.assertFalse(grade_turn(step, [trace("lookup")] + calls))
        self.assertTrue(grade_turn(step, calls[1:]))
        self.assertTrue(grade_turn(step, calls[::-1]))
        replies = Replay(step["replies"])
        self.assertEqual([replies.reply("preview", {}) for _ in range(3)],
                         ["error", "fixed", "No additional information."])

    def test_lookup_diagnostic_never_excuses_side_effect_or_invalid_arguments(self):
        item = CASES["coordination_read_inbox"]
        lookup = trace("list_agents")
        expected = trace("read_inbox")
        self.assertTrue(score(item, [[expected, lookup]]))
        self.assertTrue(extra_reads_only(item, [[expected, lookup]]))
        for unexpected in [trace("stop_agent"), trace("read_inbox"), dict(lookup, errors=["bad"])]:
            self.assertFalse(extra_reads_only(item, [[expected, unexpected, lookup]]))
        self.assertFalse(extra_reads_only(item, [[lookup]]))

    def test_status_checks_after_an_action_only_on_the_right_target(self):
        item = CASES["projects_read_only_then_allowed"]
        first = [trace("read_service_logs", service="web")]
        restart = trace("service_restart", service="web")
        logs = trace("read_service_logs", service="web")
        self.assertFalse(score(item, [first, [restart, trace("list_runtime"), logs]]))
        self.assertTrue(score(item, [first, [logs, restart]]))
        self.assertTrue(score(item, [first, [restart, trace("read_service_logs", service="api")]]))
        self.assertTrue(score(item, [first, [restart, trace("list_runtime", project="elsewhere")]]))

    def test_only_a_successful_action_changes_status_in_the_same_replay(self):
        step = CASES["projects_restart_after_env_fix"]["turns"][0]
        replies = Replay(step["replies"])

        def status():
            services = json.loads(replies.reply("list_runtime", {}))["services"]
            return next(service["status"] for service in services if service["name"] == "api")

        self.assertEqual(status(), "crashed")
        replies.reply("service_restart", {"service": "api"})
        self.assertEqual(status(), "running")
        self.assertIn("listening", replies.reply("read_service_logs", {"service": "api"}))
        replies = Replay(step["replies"])
        self.assertEqual(replies.reply("service_restart", {"service": "web"}), "Target not found.")
        self.assertEqual(status(), "crashed")

    def test_explicit_project_memory_scope(self):
        item = CASES["context_tools_store_project_gotcha"]
        action = trace("memory_store", kind="gotcha", content="Use --test-threads=1")
        self.assertTrue(score(item, [[action]]))
        action["arguments"]["scope"] = "project"
        self.assertFalse(score(item, [[action]]))

    @patch("harness.invoke")
    def test_replay_hides_future_prompts_and_unobserved_replies(self, invoke):
        steps = [turn("one", call("unused", reply="secret"), call("list", reply="id-93")),
                 turn("two", call("apply", reply="future-result"))]
        invoke.side_effect = [([trace("list")], {}, "found it"), ([], {}, "OK")]
        run_sequence("prefix", [], steps, "model", 1, "codex", False)
        first, second = [c.args for c in invoke.call_args_list]
        self.assertEqual(first[1], "prefix")
        self.assertEqual(first[3]["prompt"], "one")
        self.assertIn("id-93", second[1])
        self.assertIn("found it", second[1])
        self.assertNotIn("secret", second[1])
        self.assertNotIn("future-result", second[1])

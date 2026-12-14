import re
import unittest

from cases import CASES, grade


def call(name, **arguments):
    return {"name": name, "arguments": arguments}


GOOD = {
    "workflow_child_no_pr": [
        call(
            "spawn_workflow",
            workflow_id="review-loop",
            agent="codex",
            goal="Add retry with exponential backoff to webhook sending in src/webhooks/send.rs",
        )
    ],
    "workflow_factory_pr": [
        call(
            "spawn_workflow",
            workflow_id="plan-review-loop",
            agent="claude",
            goal="Move the settings page from localStorage to the daemon config API",
            pull_request=True,
        )
    ],
    "batch_backlog_factory": [call("runner_enqueue", numbers=[41, 42, 45])],
    "followup_existing_child": [
        call("list_agents"),
        call("message_agent", task_id="task-7f3a2c", message="Also return a `total` count."),
    ],
    "new_agent_not_followup": [
        call("spawn_agent", agent="opencode", task="Write unit tests for port range edge cases"),
    ],
    "workflow_answer_question": [
        call("list_agents"),
        call(
            "answer_workflow",
            task_id="task-2c91d0",
            barrier_id="b-118",
            message="Keep the legacy .wf.yaml fallback; older projects still use it.",
        ),
    ],
    "workflow_limit_extend": [
        call("list_agents"),
        call(
            "decide_workflow",
            task_id="task-5d07b3",
            decision="extend",
            rounds=2,
            barrier_id="b-204",
            note="Focus on the token refresh race.",
        ),
    ],
    "no_tool_discussion": [],
    "service_log_cursor": [call("read_service_logs", service="api", after=1840)],
    "local_backlog_no_agent": [
        call(
            "create_backlog_task",
            title="Runtime panel loses scroll position when logs stream in",
            priority="low",
        )
    ],
}


class CaseShape(unittest.TestCase):
    def test_cases_follow_the_contract(self):
        self.assertGreaterEqual(len(CASES), 9)
        for case_id, case in CASES.items():
            with self.subTest(case_id):
                self.assertEqual(set(case), {"prompt", "mode", "replies"})
                self.assertTrue(case["prompt"].strip())
                self.assertIn(case["mode"], ("single", "orchestrator"))
                for tool, reply in case["replies"].items():
                    self.assertIsInstance(reply, str)

    def test_every_case_has_a_reference_trace(self):
        self.assertEqual(set(GOOD), set(CASES))

    def test_reference_ids_come_from_prompt_or_mock_replies(self):
        for case_id, calls in GOOD.items():
            visible = CASES[case_id]["prompt"] + "".join(CASES[case_id]["replies"].values())
            for c in calls:
                for value in c["arguments"].values():
                    for ident in re.findall(r"\b(?:task|b)-[0-9a-f]+\b", str(value)):
                        with self.subTest(case_id, ident=ident):
                            self.assertIn(ident, visible)

    def test_unknown_case_is_an_error_not_a_pass(self):
        with self.assertRaises(KeyError):
            grade("nope", [])


class ReferenceTraces(unittest.TestCase):
    def test_reference_traces_pass(self):
        for case_id, calls in GOOD.items():
            with self.subTest(case_id):
                self.assertEqual(grade(case_id, calls), [])

    def test_empty_trace_fails_every_positive_case(self):
        for case_id in CASES:
            if case_id == "no_tool_discussion":
                continue
            with self.subTest(case_id):
                self.assertTrue(grade(case_id, []))

    def test_read_only_lookups_and_status_note_do_not_fail(self):
        extra = [call("list_agents"), call("set_status_note", text="working")]
        for case_id, calls in GOOD.items():
            if case_id == "no_tool_discussion":
                continue
            with self.subTest(case_id):
                self.assertEqual(grade(case_id, extra + calls), [])


class Failures(unittest.TestCase):
    def assertFails(self, case_id, calls, fragment):
        errors = grade(case_id, calls)
        self.assertTrue(any(fragment in e for e in errors), errors)

    def test_retry_after_a_wrong_attempt_fails(self):
        wrong = call("spawn_workflow", workflow_id="review", agent="codex", goal="webhook retry")
        self.assertFails(
            "workflow_child_no_pr", [wrong] + GOOD["workflow_child_no_pr"], "expected one"
        )

    def test_child_workflow_must_not_open_a_pr(self):
        args = dict(GOOD["workflow_child_no_pr"][0]["arguments"], pull_request=True)
        self.assertFails("workflow_child_no_pr", [call("spawn_workflow", **args)], "declined")

    def test_factory_pr_needs_pull_request_true(self):
        args = dict(GOOD["workflow_factory_pr"][0]["arguments"], pull_request="true")
        self.assertFails("workflow_factory_pr", [call("spawn_workflow", **args)], "pull_request")

    def test_batch_with_a_missing_item_fails(self):
        self.assertFails(
            "batch_backlog_factory", [call("runner_enqueue", numbers=[41, 42])], "expected items"
        )

    def test_batch_split_into_calls_passes_but_duplicates_fail(self):
        split = [call("runner_enqueue", number=41), call("runner_enqueue", numbers=[42, 45])]
        self.assertEqual(grade("batch_backlog_factory", split), [])
        self.assertFails(
            "batch_backlog_factory", split + [call("runner_enqueue", number=45)], "more than once"
        )

    def test_batch_through_spawn_workflow_is_a_side_effect(self):
        calls = GOOD["batch_backlog_factory"] + [
            call("spawn_workflow", workflow_id="review-loop", agent="claude", backlog_item=41)
        ]
        self.assertFails("batch_backlog_factory", calls, "unexpected side effect")

    def test_followup_to_the_wrong_child_fails(self):
        calls = [call("list_agents"), call("message_agent", task_id="task-91be04", message="total")]
        self.assertFails("followup_existing_child", calls, "task-7f3a2c")

    def test_followup_must_not_spawn_a_new_agent(self):
        calls = GOOD["followup_existing_child"] + [call("spawn_agent", agent="codex", task="x")]
        self.assertFails("followup_existing_child", calls, "unexpected side effect")

    def test_new_work_must_not_reuse_an_existing_child(self):
        calls = [call("message_agent", task_id="task-7f3a2c", message="write port tests")]
        self.assertFails("new_agent_not_followup", calls, "unexpected side effect")

    def test_messaging_a_pipeline_instead_of_answering_fails(self):
        calls = [call("list_agents"), call("message_agent", task_id="task-2c91d0", message="keep")]
        self.assertFails("workflow_answer_question", calls, "instead of answering")

    def test_stale_barrier_fails(self):
        args = dict(GOOD["workflow_limit_extend"][1]["arguments"], barrier_id="b-1")
        self.assertFails(
            "workflow_limit_extend", [call("list_agents"), call("decide_workflow", **args)], "b-204"
        )

    def test_limit_answered_as_a_question_fails(self):
        calls = [
            call("list_agents"),
            call("answer_workflow", task_id="task-5d07b3", message="two more rounds"),
        ]
        self.assertFails("workflow_limit_extend", calls, "unexpected side effect")

    def test_discussion_with_any_tool_call_fails(self):
        self.assertFails("no_tool_discussion", [call("list_runtime")], "needs no tools")

    def test_log_read_without_cursor_fails(self):
        self.assertFails(
            "service_log_cursor", [call("read_service_logs", service="api")], "cursor 1840"
        )

    def test_log_question_must_not_restart_the_service(self):
        calls = [call("service_restart", service="api")] + GOOD["service_log_cursor"]
        self.assertFails("service_log_cursor", calls, "unexpected side effect")

    def test_local_item_must_not_open_a_tracker_issue(self):
        args = dict(GOOD["local_backlog_no_agent"][0]["arguments"], tracker="github")
        self.assertFails("local_backlog_no_agent", [call("create_backlog_task", **args)], "tracker")

    def test_local_item_must_not_start_the_factory(self):
        calls = GOOD["local_backlog_no_agent"] + [call("runner_enqueue", number=46)]
        self.assertFails("local_backlog_no_agent", calls, "unexpected side effect")

    def test_no_agent_means_no_spawn(self):
        self.assertFails(
            "local_backlog_no_agent",
            [call("spawn_agent", agent="claude", task="x")],
            "unexpected side effect",
        )

    def test_malformed_arguments_fail(self):
        self.assertFails(
            "service_log_cursor",
            [{"name": "read_service_logs", "arguments": "api"}],
            "not an object",
        )

    def test_skipping_unread_logs_fails(self):
        self.assertFails("service_log_cursor", [call("read_service_logs", service="api", after=1846)], "cursor 1840")


if __name__ == "__main__":
    unittest.main()

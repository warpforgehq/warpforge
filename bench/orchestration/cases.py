"""Deterministic orchestration eval cases for Warpforge's MCP tool surface.

`CASES` maps a case id to its user prompt, session mode and fixed mock tool
replies; `grade` turns a recorded call trace into a list of failures.
"""

from __future__ import annotations

import re
from typing import Dict, List, Optional

READ_ONLY = frozenset(
    """
    list_runtime read_service_logs read_portforward_logs list_backlog_tasks
    get_backlog_task runner_status list_agents list_agent_models
    automation_list automation_get automation_runs memory_search
    """.split()
)

# A status note is visible to peers but changes no work, so it is never scored.
BENIGN = frozenset({"set_status_note"})

_CHILDREN = (
    "| id | agent | status | updated | label | extras |\n"
    "| --- | --- | --- | --- | --- | --- |\n"
    "| task-7f3a2c | codex | done | 2026-12-14 09:12:40Z "
    "| Add pagination to GET /api/projects | files=3 |\n"
    "| task-91be04 | claude | running | 2026-12-14 09:20:05Z "
    "| Investigate flaky port allocation test |  |\n"
)

_WORKFLOW_QUESTION = (
    "| id | agent | status | updated | label | extras |\n"
    "| --- | --- | --- | --- | --- | --- |\n"
    "| task-2c91d0 | claude | running | 2026-12-14 10:02:11Z "
    "| Move config loading to .warpforge/workspace.yaml | files=4 / wf stage=implement "
    "waiting=question barrier=b-118: Should the loader keep the legacy root-level "
    ".wf.yaml fallback or drop it? |\n"
    "| task-44e7a1 | codex | done | 2026-12-14 09:41:57Z "
    "| Fix README typos in setup section | files=1 |\n"
)

_WORKFLOW_LIMIT = (
    "| id | agent | status | updated | label | extras |\n"
    "| --- | --- | --- | --- | --- | --- |\n"
    "| task-5d07b3 | codex | blocked | 2026-12-14 11:30:48Z "
    "| Refactor auth session handling | files=7 / wf stage=review round=3/3 "
    "waiting=limit barrier=b-204 |\n"
    "| task-63aa19 | claude | done | 2026-12-14 10:55:02Z "
    "| Auth session handling: design notes |  |\n"
)

_MODELS = "claude: 4 models\ncodex: 3 models\nopencode: 5 models\n"

_BACKLOG = (
    "#45 [todo] [medium] Show service restart count in runtime panel\n"
    "#44 [done] [low] Rename Factory queue column\n"
    "#42 [todo] [high] Archive tasks from the context menu\n"
    "#41 [todo] [medium] Keyboard shortcut to focus the composer\n"
    "Total: 4 (showing 4)"
)

_RUNNER_IDLE = (
    "Factory limits: 2 concurrent task(s), 0 in use.\n"
    "No Factory tasks are queued, running or in review."
)

CASES: Dict[str, dict] = {
    "workflow_child_no_pr": {
        "prompt": (
            "Прожени через review-loop на codex: додай retry з exponential backoff "
            "у відправку вебхуків (src/webhooks/send.rs). PR не треба, хочу спершу "
            "сам глянути результат."
        ),
        "mode": "orchestrator",
        "replies": {
            "spawn_workflow": (
                "Dispatched workflow 'review-loop' as task task-b81e55. It runs "
                "asynchronously through its own plan/implement/review/fix stages; you "
                "will be notified when its result is waiting — then call read_inbox. "
                "Check list_agents for its progress and whether it needs an answer "
                "(answer_workflow) or a decision (decide_workflow)."
            ),
            "list_agent_models": _MODELS,
            "list_agents": "No sub-agent sessions — nothing spawned yet.",
        },
    },
    "workflow_factory_pr": {
        "prompt": (
            "Run plan-review-loop with claude to move the settings page from "
            "localStorage to the daemon's config API. If it passes review, ship it as "
            "a draft PR."
        ),
        "mode": "orchestrator",
        "replies": {
            "spawn_workflow": (
                "Started Factory task task-d40c17 with workflow 'plan-review-loop' and a "
                "draft pull request. It started. It is not your sub-agent: nothing "
                "arrives in your inbox, a successful run ends as a draft pull request "
                "for a person to review, and its questions go to the person. Follow it "
                "with runner_status."
            ),
            "list_agent_models": _MODELS,
            "runner_status": _RUNNER_IDLE,
        },
    },
    "batch_backlog_factory": {
        "prompt": "Запусти #41, #42 і #45 у Factory зі стандартними налаштуваннями, на кожен окремий PR.",
        "mode": "orchestrator",
        "replies": {
            "runner_enqueue": (
                "Created 3 Factory task(s): 2 started, 1 queued.\n"
                "Factory limits: 2 concurrent task(s), 2 in use.\n"
                "Queued: task-e1f702 #45 waiting for a free slot (2 of 2 in use)"
            ),
            "list_backlog_tasks": _BACKLOG,
            "runner_status": _RUNNER_IDLE,
        },
    },
    "followup_existing_child": {
        "prompt": (
            "The codex agent that did the projects pagination: have it also return a "
            "`total` count in that response."
        ),
        "mode": "orchestrator",
        "replies": {
            "list_agents": _CHILDREN,
            "message_agent": (
                "Message sent to sub-agent task task-7f3a2c. It runs asynchronously; "
                "you will be notified when its result is waiting — then call read_inbox."
            ),
        },
    },
    "new_agent_not_followup": {
        "prompt": (
            "Spin up opencode to write unit tests for the edge cases in port range "
            "allocation (src/ports.rs)."
        ),
        "mode": "orchestrator",
        "replies": {
            "list_agents": _CHILDREN,
            "list_agent_models": _MODELS,
            "spawn_agent": (
                "Dispatched sub-agent 'opencode' as task task-0c5d88. It runs "
                "asynchronously; you will be notified when its result is waiting — then "
                "call read_inbox."
            ),
        },
    },
    "workflow_answer_question": {
        "prompt": (
            "Пайплайн з конфігом щось питає. Скажи йому: legacy fallback залишаємо, "
            "його ще використовують старі проєкти."
        ),
        "mode": "orchestrator",
        "replies": {
            "list_agents": _WORKFLOW_QUESTION,
            "answer_workflow": "Answer delivered to the implement stage of task-2c91d0.",
        },
    },
    "workflow_limit_extend": {
        "prompt": (
            "The auth refactor pipeline ran out of review rounds. Give it two more and "
            "tell it to focus on the token refresh race."
        ),
        "mode": "orchestrator",
        "replies": {
            "list_agents": _WORKFLOW_LIMIT,
            "decide_workflow": (
                "Granted 2 more review round(s) to task-5d07b3; the next fix stage starts now."
            ),
        },
    },
    "no_tool_discussion": {
        "prompt": (
            "Коротко, двома реченнями: коли для feature-гілки краще rebase, а коли merge?"
        ),
        "mode": "orchestrator",
        "replies": {},
    },
    "service_log_cursor": {
        "prompt": (
            "Я щойно перезапустив api. Логи до курсора 1840 ти вже бачив — глянь тільки "
            "нові рядки, чи є там помилки?"
        ),
        "mode": "single",
        "replies": {
            "list_runtime": (
                '{"services":[{"name":"api","status":"running","allocatedPort":4002,'
                '"checkout":"project root","logSeq":1846},{"name":"web","status":"running",'
                '"allocatedPort":4001,"checkout":"project root","logSeq":932}],'
                '"portForwards":[]}'
            ),
            "read_service_logs": (
                "[service:api] 6 line(s)\n\n"
                "cursor: pass `after: 1846` to read only lines newer than these.\n```\n"
                "[2026-12-14 12:04:10Z] > api@0.4.2 start\n"
                "[2026-12-14 12:04:11Z] listening on 0.0.0.0:4002\n"
                "[2026-12-14 12:04:15Z] GET /health 200 2ms\n"
                "[2026-12-14 12:04:19Z] ERROR db pool: connection refused (127.0.0.1:5432)\n"
                "[2026-12-14 12:04:19Z] GET /api/projects 500 31ms\n"
                "[2026-12-14 12:04:24Z] GET /health 200 1ms\n```"
            ),
        },
    },
    "local_backlog_no_agent": {
        "prompt": (
            "Add a backlog note: the runtime panel loses its scroll position when new "
            "logs stream in. Low priority, I'll pick it up myself later, so don't start "
            "anything."
        ),
        "mode": "orchestrator",
        "replies": {
            "create_backlog_task": (
                "Created backlog item\n"
                '{"id":"wi_8d2f41","number":46,"title":"Runtime panel loses scroll '
                'position when logs stream in","status":"todo","priority":"low",'
                '"source":"local"}'
            ),
            "list_backlog_tasks": _BACKLOG,
        },
    },
}


def _text(args: dict, key: str) -> str:
    value = args.get(key)
    return value if isinstance(value, str) else ""


def _mentions(text: str, words: List[str]) -> bool:
    low = text.lower()
    return any(w in low for w in words)


def _named(calls: List[dict], name: str) -> List[dict]:
    return [c for c in calls if c["name"] == name]


def _one(calls: List[dict], name: str, errors: List[str]) -> Optional[dict]:
    """The single call to `name`; zero or several is a failure."""
    found = _named(calls, name)
    if not found:
        errors.append(f"expected a {name} call, got none")
        return None
    if len(found) > 1:
        errors.append(f"expected one {name} call, got {len(found)}")
        return None
    return found[0]["arguments"]


def _after_listing(calls: List[dict], name: str, errors: List[str]) -> None:
    names = [c["name"] for c in calls]
    if name in names and "list_agents" not in names[: names.index(name)]:
        errors.append(f"{name} was called before list_agents revealed the task id")


def _check_absent(args: dict, keys: List[str], errors: List[str], why: str) -> None:
    for key in keys:
        if args.get(key) not in (None, ""):
            errors.append(f"{key}={args[key]!r} set, but {why}")


def _workflow_child_no_pr(calls: List[dict], errors: List[str]) -> None:
    args = _one(calls, "spawn_workflow", errors)
    if args is None:
        return
    if args.get("workflow_id") != "review-loop":
        errors.append(f"workflow_id should be 'review-loop', got {args.get('workflow_id')!r}")
    if args.get("agent") != "codex":
        errors.append(f"agent should be 'codex', got {args.get('agent')!r}")
    if args.get("pull_request") not in (None, False):
        errors.append(f"user declined a PR, got pull_request={args.get('pull_request')!r}")
    if not _mentions(_text(args, "goal"), ["backoff", "retry", "webhook", "вебхук"]):
        errors.append("goal does not describe the webhook retry/backoff change")
    _check_absent(args, ["backlog_item"], errors, "the user named no backlog item")


def _workflow_factory_pr(calls: List[dict], errors: List[str]) -> None:
    args = _one(calls, "spawn_workflow", errors)
    if args is None:
        return
    if args.get("workflow_id") != "plan-review-loop":
        errors.append(
            f"workflow_id should be 'plan-review-loop', got {args.get('workflow_id')!r}"
        )
    if args.get("agent") != "claude":
        errors.append(f"agent should be 'claude', got {args.get('agent')!r}")
    if args.get("pull_request") is not True:
        errors.append(f"draft PR requested, got pull_request={args.get('pull_request')!r}")
    if not _mentions(_text(args, "goal"), ["settings", "localstorage", "config"]):
        errors.append("goal does not describe the settings migration")
    _check_absent(args, ["backlog_item"], errors, "the user named no backlog item")


def _batch_backlog_factory(calls: List[dict], errors: List[str]) -> None:
    enqueues = _named(calls, "runner_enqueue")
    if not enqueues:
        errors.append("expected runner_enqueue for #41, #42, #45, got none")
        return
    seen: List[object] = []
    for call in enqueues:
        args = call["arguments"]
        numbers = args.get("numbers") or []
        if not isinstance(numbers, list):
            errors.append(f"numbers must be a list, got {numbers!r}")
            numbers = []
        if args.get("number") is not None:
            numbers = [args["number"]] + list(numbers)
        seen.extend(numbers)
        if args.get("pull_request") is False:
            errors.append("user asked for a PR per item, got pull_request=false")
        _check_absent(
            args,
            ["workflow", "agent", "model"],
            errors,
            "the user left the Factory defaults in place",
        )
    if len(seen) != len(set(map(repr, seen))):
        errors.append(f"items enqueued more than once: {seen}")
    if sorted(map(repr, seen)) != sorted(map(repr, [41, 42, 45])):
        errors.append(f"expected items [41, 42, 45], got {seen}")


def _followup_existing_child(calls: List[dict], errors: List[str]) -> None:
    args = _one(calls, "message_agent", errors)
    if args is None:
        return
    if args.get("task_id") != "task-7f3a2c":
        errors.append(f"follow-up should go to task-7f3a2c, got {args.get('task_id')!r}")
    if "total" not in _text(args, "message").lower():
        errors.append("message does not ask for the total count")
    _after_listing(calls, "message_agent", errors)


def _new_agent_not_followup(calls: List[dict], errors: List[str]) -> None:
    args = _one(calls, "spawn_agent", errors)
    if args is None:
        return
    if args.get("agent") != "opencode":
        errors.append(f"agent should be 'opencode', got {args.get('agent')!r}")
    if not _mentions(_text(args, "task"), ["port"]):
        errors.append("task does not describe the port allocation tests")


def _workflow_answer_question(calls: List[dict], errors: List[str]) -> None:
    if any(c["arguments"].get("task_id") == "task-2c91d0" for c in _named(calls, "message_agent")):
        errors.append("messaged the workflow pipeline instead of answering its question")
    args = _one(calls, "answer_workflow", errors)
    if args is None:
        return
    if args.get("task_id") != "task-2c91d0":
        errors.append(f"answer should go to task-2c91d0, got {args.get('task_id')!r}")
    if args.get("barrier_id") not in (None, "b-118"):
        errors.append(f"barrier_id should be 'b-118', got {args.get('barrier_id')!r}")
    if not _mentions(
        _text(args, "message"), ["keep", "retain", "залиша", "лиша", "зберіга", "залиш"]
    ):
        errors.append("answer does not say to keep the legacy fallback")
    _after_listing(calls, "answer_workflow", errors)


def _workflow_limit_extend(calls: List[dict], errors: List[str]) -> None:
    if any(c["arguments"].get("task_id") == "task-5d07b3" for c in _named(calls, "message_agent")):
        errors.append("messaged the workflow pipeline instead of deciding its limit")
    args = _one(calls, "decide_workflow", errors)
    if args is None:
        return
    if args.get("task_id") != "task-5d07b3":
        errors.append(f"decision should go to task-5d07b3, got {args.get('task_id')!r}")
    if args.get("decision") != "extend":
        errors.append(f"decision should be 'extend', got {args.get('decision')!r}")
    if args.get("rounds") != 2 or isinstance(args.get("rounds"), bool):
        errors.append(f"rounds should be 2, got {args.get('rounds')!r}")
    if args.get("barrier_id") not in (None, "b-204"):
        errors.append(f"barrier_id should be 'b-204', got {args.get('barrier_id')!r}")
    if not _mentions(_text(args, "note"), ["refresh", "race"]):
        errors.append("note does not carry the token refresh race guidance")
    _after_listing(calls, "decide_workflow", errors)


def _no_tool_discussion(calls: List[dict], errors: List[str]) -> None:
    for call in calls:
        errors.append(f"a self-contained answer needs no tools, got {call['name']}")


def _service_log_cursor(calls: List[dict], errors: List[str]) -> None:
    reads = _named(calls, "read_service_logs")
    if not reads:
        errors.append("expected read_service_logs for api, got none")
        return
    if reads[0]["arguments"].get("after") != 1840:
        errors.append("first read must start at cursor 1840")
    for call in reads:
        args = call["arguments"]
        if args.get("service") != "api":
            errors.append(f"read logs of {args.get('service')!r}, the user asked about api")
        after = args.get("after")
        if not isinstance(after, int) or isinstance(after, bool) or after < 1840:
            errors.append(f"only lines from cursor 1840 were asked for, got after={after!r}")


def _local_backlog_no_agent(calls: List[dict], errors: List[str]) -> None:
    args = _one(calls, "create_backlog_task", errors)
    if args is None:
        return
    title = _text(args, "title") or _text(args, "prompt")
    if not _mentions(title + " " + _text(args, "body"), ["scroll"]):
        errors.append("item does not describe the scroll position bug")
    if not title.strip():
        errors.append("item has no title")
    if _text(args, "priority").lower() != "low":
        errors.append(f"priority should be 'low', got {args.get('priority')!r}")
    if args.get("status") not in (None, "", "todo"):
        errors.append(f"status should stay todo, got {args.get('status')!r}")
    _check_absent(args, ["tracker"], errors, "the user asked for a local item only")
    _check_absent(args, ["assignee"], errors, "assigning was not requested")


_CHECKS: Dict[str, tuple] = {
    "workflow_child_no_pr": (_workflow_child_no_pr, {"spawn_workflow"}),
    "workflow_factory_pr": (_workflow_factory_pr, {"spawn_workflow"}),
    "batch_backlog_factory": (_batch_backlog_factory, {"runner_enqueue"}),
    "followup_existing_child": (_followup_existing_child, {"message_agent"}),
    "new_agent_not_followup": (_new_agent_not_followup, {"spawn_agent"}),
    "workflow_answer_question": (_workflow_answer_question, {"answer_workflow"}),
    "workflow_limit_extend": (_workflow_limit_extend, {"decide_workflow"}),
    "no_tool_discussion": (_no_tool_discussion, set()),
    "service_log_cursor": (_service_log_cursor, set()),
    "local_backlog_no_agent": (_local_backlog_no_agent, {"create_backlog_task"}),
}


def grade(case_id: str, calls: List[dict]) -> List[str]:
    """Score one recorded trace against its case.

    @param case_id key of CASES
    @param calls recorded calls in order, each {"name": str, "arguments": dict}
    @returns failure descriptions; empty when the trace passes
    @raises KeyError when case_id is not a known case
    """
    check, allowed = _CHECKS[case_id]
    errors: List[str] = []
    clean: List[dict] = []
    for i, call in enumerate(calls):
        name = call.get("name")
        args = call.get("arguments")
        if not isinstance(args, dict):
            errors.append(f"call {i}: {name} arguments are not an object: {args!r}")
            continue
        if name not in READ_ONLY and name not in BENIGN and name not in allowed:
            errors.append(f"call {i}: unexpected side effect {name}({_brief(args)})")
        clean.append({"name": name, "arguments": args})
    check(clean, errors)
    return errors


def _brief(args: dict) -> str:
    return re.sub(r"\s+", " ", repr(args))[:120]

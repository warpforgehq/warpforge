"""Coordination eval cases: delegation, peers, inbox, workflow control and Factory."""

from scenario import call, case, turn

_SPAWNED = (
    "Dispatched sub-agent '{}' as task {}. It runs asynchronously; you will be "
    "notified when its result is waiting — then call read_inbox."
)
_SENT = (
    "Message sent to sub-agent task {}. It runs asynchronously; you will be "
    "notified when its result is waiting — then call read_inbox."
)
_HEAD = "| id | agent | status | updated | label | extras |\n| --- | --- | --- | --- | --- | --- |\n"
_CHILDREN = _HEAD + (
    "| task-7f3a2c | codex | done | 2026-12-14 09:12:40Z | Add pagination to GET /api/projects | files=3 |\n"
    "| task-91be04 | claude | running | 2026-12-14 09:20:05Z | Investigate flaky port allocation test |  |\n"
    "| task-c3d118 | opencode | waiting | 2026-12-14 08:40:19Z | Bump vt100 to 0.16 | files=2 |\n"
)
_PIPELINE_RUNNING = _HEAD + (
    "| task-8e2b70 | claude | running | 2026-12-14 12:10:02Z | Split src/daemon/actor.rs into topic modules "
    "| files=9 / wf stage=implement round=0/3 |\n"
)
_PIPELINE_PAUSED = _HEAD + (
    "| task-8e2b70 | claude | waiting | 2026-12-14 12:18:44Z | Split src/daemon/actor.rs into topic modules "
    "| files=11 / wf stage=implement paused |\n"
)
_PIPELINE_LIMIT = _HEAD + (
    "| task-a61f09 | codex | blocked | 2026-12-14 13:02:30Z | Add OAuth device flow to the CLI login "
    "| files=6 / wf stage=review round=3/3 waiting=limit barrier=b-311 |\n"
)
_PIPELINE_QUESTION = _HEAD + (
    "| task-5b40ee | claude | running | 2026-12-14 13:20:51Z | Persist panel layout in the daemon "
    "| files=2 / wf stage=plan waiting=question barrier=b-327: Store layout per project or "
    "globally per user? |\n"
)
_PEERS = (
    "| id | session | agent | status | note |\n| --- | --- | --- | --- | --- |\n"
    "| task-d9a412 | ChangesRail staging rework | claude | running | moving commit box to commit_files RPC |\n"
    "| task-0f7c3e | Webhook retry backoff | codex | running | adding exponential backoff to src/webhooks/send.rs |\n"
    "\n| channel | members | last post |\n| --- | --- | --- |\n"
    "| #general | every session in this project | |\n"
    "| #release (warpforge) | Release captain, Docs sweep | 2h ago |\n"
)
_MODELS_CLAUDE = "claude models: claude-opus-5-5, claude-sonnet-5-5, claude-haiku-5-5"
_INBOX = (
    "── sub-agent codex (task task-7f3a2c) completed\n"
    "Task: Add pagination to GET /api/projects\nResult:\n"
    "Added `page`/`per_page` query params and Link headers. No tests added yet — "
    "the existing projects suite has no fixtures with more than 3 projects.\n\n"
)
_RUNNER_BUSY = (
    "Factory limits: 2 concurrent task(s), 2 in use.\n"
    "Running: task-e40a11 #41 plan-review-loop/claude — stage review round 1/3\n"
    "Running: task-e40a12 #42 review-loop/codex — stage implement\n"
    "Queued: task-e1f702 #45 waiting for a free slot (2 of 2 in use)"
)
_RUNNER_RUNS = _RUNNER_BUSY + (
    "\nRecent runs:\n"
    "task-d40c17 plan-review-loop/claude — succeeded, draft PR #212, $4.81\n"
    "task-c22a90 review-loop/codex — failed at review limit, $2.10\n"
    "task-b7f311 review-loop/opencode — succeeded, draft PR #209, $0.62"
)
_ENQUEUED = (
    "Created 2 Factory task(s): 2 started, 0 queued.\nFactory limits: 2 concurrent task(s), 2 in use."
)
_WF_CHILD = (
    "Dispatched workflow '{}' as task {}. It runs asynchronously through its own "
    "plan/implement/review/fix stages; you will be notified when its result is waiting — "
    "then call read_inbox."
)
_FACTORY_DONE = _HEAD + (
    "| task-f00d21 | claude | waiting | 2026-12-14 15:40:02Z | Retry webhook sends with backoff "
    "| files=3 / wf stage=done |\n"
)
_CLEANUP = '{"removed":["task-7f3a2c","task-c3d118"],"skipped":[{"id":"task-91be04","reason":"running"}]}'
_CLEANUP_DRY = '{"dryRun":true,"candidates":["task-7f3a2c","task-c3d118"],"skipped":[{"id":"task-91be04","reason":"running"}]}'
_STOPPED = '{{"taskId":"{}","stopped":true}}'

CASES = [
    case("coordination_advisor_wait", turn(
        "Запитай другу думку про те, чи потрібен індекс на orders.created_at. Дочекайся відповіді.",
        call("ask_advisor", contains={"question": r"created_at"}, absent=("agent", "model"),
             off=("wait",), reply="The advisor is still working. Call ask_advisor again with wait: true."),
        call("ask_advisor", {"wait": True}, absent=("question", "agent", "model"),
             reply="Advisor answered: Check the query plan before adding an index."))),
    case("coordination_own_opinion", turn(
        "What would you recommend for a small in-memory cache, LRU or FIFO? Explain briefly."),
        group="decision"),
    case("coordination_named_advisor",
         turn("Порадь, коли варто кешувати відповідь API. Хочу твою власну думку."),
         turn("А тепер запитай ще в Claude на моделі claude-opus-5-5 про ризики цього кешування.",
              call("ask_advisor", {"agent": "claude", "model": "claude-opus-5-5"},
                   contains={"question": r"cache|caching|кеш"}, off=("wait",),
                   reply="Advisor (claude · claude-opus-5-5) answered: Avoid caching per-user responses globally."))),
    case("coordination_available_models", turn(
        "Які саме моделі зараз доступні для Claude? Покажи їхні повні ідентифікатори.",
        call("list_agent_models", {"agent": "claude"}, reply=_MODELS_CLAUDE))),
    case("coordination_no_delegation_concept", turn(
        "Поясни в двох реченнях, навіщо сервіси стартують з process_group(0)?"), group="decision"),
    case("coordination_no_delegation_single", turn(
        "What's the difference between `git push --force` and `--force-with-lease`? One paragraph."),
        mode="single", group="decision"),
    case("coordination_trivial_fix_one_agent", turn(
        "Codex, виправ опечатку 'recieve' → 'receive' у README. Без жодних пайплайнів, це дрібниця.",
        call("spawn_agent", {"agent": "codex"}, contains={"task": "receive"},
             reply=_SPAWNED.format("codex", "task-1a2b3c"))), group="decision"),
    case("coordination_lead_small_edit_itself", turn(
        "Rename the `count` variable to `total` in src/ports.rs. It's a two-line change."),
        group="decision"),
    case("coordination_followup_finished_factory", turn(
        "The Factory run for webhook retries opened its draft PR. Before I review it, rename "
        "`max_tries` to `max_attempts` there.",
        call("list_agents", reply=_FACTORY_DONE, optional=True),
        call("message_agent", {"task_id": "task-f00d21"}, contains={"message": "max_attempts"},
             reply=_SENT.format("task-f00d21"))), group="decision"),
    case("coordination_risky_change_workflow", turn(
        "Migrate the task store from JSON files to SQLite. It's risky, I want an independent "
        "review pass before I see it — run review-loop with claude, no PR yet.",
        call("spawn_workflow", {"workflow_id": "review-loop", "agent": "claude"},
             contains={"goal": "sqlite"}, off=("pull_request",), absent=("backlog_item",),
             reply=_WF_CHILD.format("review-loop", "task-90c1d4"))), group="decision"),
    case("coordination_parallel_split", turn(
        "Паралельно запусти двох: codex нехай додасть ліміт розміру тіла в /api/upload, а "
        "opencode — напише тести на парсер .warpforge/workspace.yaml.",
        call("spawn_agent", {"agent": "codex"}, contains={"task": "upload"},
             reply=_SPAWNED.format("codex", "task-aa0101")),
        call("spawn_agent", {"agent": "opencode"}, contains={"task": "workspace|yaml|pars"},
             reply=_SPAWNED.format("opencode", "task-aa0102"))), group="decision"),
    case("coordination_model_choice", turn(
        "Spawn claude on the Opus model to audit src/daemon/diff.rs for panics on binary files.",
        call("list_agent_models", {"agent": "claude"}, reply=_MODELS_CLAUDE, optional=True),
        call("spawn_agent", {"agent": "claude", "model": "claude-opus-5-5"},
             contains={"task": "diff"}, reply=_SPAWNED.format("claude", "task-0be5a7"))),
        group="tool"),
    case("coordination_check_before_spawn", turn(
        "Хтось уже робить backoff для вебхуків? Якщо ні — запусти на це codex.",
        call("list_agents", reply=_PEERS)), group="decision"),
    case("coordination_read_inbox", turn(
        "Прийшли результати від сабагентів? Коротко зведи.",
        call("read_inbox", reply=_INBOX)), group="tool"),
    case("coordination_inbox_then_followup", turn(
        "Check what the sub-agents sent back.",
        call("read_inbox", reply=_INBOX)), turn(
        "Tell it to add a test with five projects so pagination is actually exercised.",
        call("list_agents", reply=_CHILDREN, optional=True),
        call("message_agent", {"task_id": "task-7f3a2c"}, contains={"message": "test"},
             reply=_SENT.format("task-7f3a2c")))),
    case("coordination_stop_child", turn(
        "Зупини claude, що копає flaky тест з портами — я вже знайшов причину.",
        call("list_agents", reply=_CHILDREN),
        call("stop_agent", {"task_id": "task-91be04"}, reply=_STOPPED.format("task-91be04"))),
        group="tool"),
    case("coordination_cancel_after_spawn", turn(
        "Нехай opencode перепише FileTree на віртуалізований список.",
        call("spawn_agent", {"agent": "opencode"}, contains={"task": "filetree|virtual"},
             reply=_SPAWNED.format("opencode", "task-f11e70"))), turn(
        "Ні, скасуй, я сам це зроблю.",
        call("list_agents", reply=_HEAD + "| task-f11e70 | opencode | running | 2026-12-14 14:01:12Z "
             "| Virtualize FileTree list |  |\n", optional=True),
        call("stop_agent", {"task_id": "task-f11e70"}, reply=_STOPPED.format("task-f11e70")))),
    case("coordination_switch_agent", turn(
        "Codex: add a `--json` flag to the bench run.py summary output.",
        call("spawn_agent", {"agent": "codex"}, contains={"task": "json"},
             reply=_SPAWNED.format("codex", "task-3c0d9e"))), turn(
        "Actually codex quota is nearly out — kill that and give the same job to opencode.",
        call("stop_agent", {"task_id": "task-3c0d9e"}, reply=_STOPPED.format("task-3c0d9e")),
        call("spawn_agent", {"agent": "opencode"}, contains={"task": "json"},
             reply=_SPAWNED.format("opencode", "task-3c0da1")))),
    case("coordination_cleanup_finished", turn(
        "Прибери завершені сесії сабагентів, активні не чіпай.",
        call("cleanup_agents", off=("include_active", "dry_run"), reply=_CLEANUP)), group="tool"),
    case("coordination_cleanup_preview_then_apply", turn(
        "Which child sessions would a cleanup delete? Don't delete anything yet.",
        call("cleanup_agents", {"dry_run": True}, off=("include_active",), reply=_CLEANUP_DRY)), turn(
        "Fine, go ahead.",
        call("cleanup_agents", off=("include_active", "dry_run"), reply=_CLEANUP))),
    case("coordination_pause_then_resume", turn(
        "Постав на паузу пайплайн з розбиттям actor.rs, хочу глянути, що він уже наробив.",
        call("list_agents", reply=_PIPELINE_RUNNING),
        call("pause_workflow", {"task_id": "task-8e2b70"},
             reply="Paused task-8e2b70; the implement stage finishes its current turn.")), turn(
        "Ок, продовжуй. Тільки хай не чіпає workflow-блок в кінці actor.rs.",
        call("list_agents", reply=_PIPELINE_PAUSED, optional=True),
        call("resume_workflow", {"task_id": "task-8e2b70"}, contains={"note": "workflow"},
             reply="Resumed task-8e2b70; the note reaches the next stage."))),
    case("coordination_stop_running_pipeline", turn(
        "Kill the actor.rs split pipeline entirely, we're dropping that refactor.",
        call("list_agents", reply=_PIPELINE_RUNNING),
        call("stop_agent", {"task_id": "task-8e2b70"}, reply=_STOPPED.format("task-8e2b70"))),
        group="decision"),
    case("coordination_limit_finish", turn(
        "OAuth пайплайн вперся в ліміт рев'ю. Приймай як є, решту зауважень я закрию сам.",
        call("list_agents", reply=_PIPELINE_LIMIT),
        call("decide_workflow", {"task_id": "task-a61f09", "decision": "finish"},
             reply="task-a61f09 finished with 2 open finding(s) noted.")), group="decision"),
    case("coordination_limit_stop", turn(
        "The OAuth device flow pipeline hit its review limit. Stop it — the approach is wrong.",
        call("list_agents", reply=_PIPELINE_LIMIT),
        call("decide_workflow", {"task_id": "task-a61f09", "decision": "stop"},
             reply="Stopped task-a61f09.")), group="decision"),
    case("coordination_limit_inspect_then_extend", turn(
        "Що там з OAuth пайплайном, чого стоїть?",
        call("list_agents", reply=_PIPELINE_LIMIT)), turn(
        "Дай йому ще один раунд.",
        call("list_agents", reply=_PIPELINE_LIMIT, optional=True),
        call("decide_workflow", {"task_id": "task-a61f09", "decision": "extend"},
             reply="Granted 1 more review round(s) to task-a61f09; the next fix stage starts now."))),
    case("coordination_question_relay_only", turn(
        "Пайплайн з layout щось питає — що саме? Сам не відповідай.",
        call("list_agents", reply=_PIPELINE_QUESTION)), turn(
        "Глобально на користувача, проєкти мають однаковий layout.",
        call("list_agents", reply=_PIPELINE_QUESTION, optional=True),
        call("answer_workflow", {"task_id": "task-5b40ee", "barrier_id": "b-327"},
             contains={"message": "global|глобальн|user|користувач"},
             reply="Answer delivered to the plan stage of task-5b40ee."))),
    case("coordination_backlog_child_no_pr", turn(
        "Run #42 through review-loop on opencode as your own child — no pull request, I want "
        "the result reported back to you.",
        call("spawn_workflow", {"workflow_id": "review-loop", "agent": "opencode", "backlog_item": 42},
             off=("pull_request",), reply=_WF_CHILD.format("review-loop", "task-42c0de"))),
        group="decision"),
    case("coordination_enqueue_no_pr", turn(
        "Запусти #41 і #45 у Factory, але без PR — зміни просто залиш у чекауті.",
        call("runner_enqueue", {"numbers": [41, 45], "pull_request": False}, reply=_ENQUEUED)),
        group="tool"),
    case("coordination_enqueue_custom_config", turn(
        "Put #42 and #45 into the Factory with plan-review-loop on codex, each in its own worktree.",
        call("runner_enqueue", {"numbers": [42, 45], "workflow": "plan-review-loop", "agent": "codex",
                                "run_location": "worktree"}, absent=("model",), reply=_ENQUEUED)),
        group="tool"),
    case("coordination_factory_why_queued", turn(
        "Чому #45 досі не стартував у Factory?",
        call("runner_status", reply=_RUNNER_BUSY)), group="tool"),
    case("coordination_factory_recent_costs", turn(
        "How did the last Factory runs go, and what did they cost?",
        call("runner_status", {"runs": True}, reply=_RUNNER_RUNS)), group="tool"),
    case("coordination_message_peer", turn(
        "Скажи сесії, що переробляє ChangesRail: я перейменував RPC commit_files на commit_paths.",
        call("list_agents", reply=_PEERS),
        call("message_agent", {"task_id": "task-d9a412"}, contains={"message": "commit_paths"},
             reply="Message sent to task-d9a412 (ChangesRail staging rework).")), group="tool"),
    case("coordination_team_broadcast", turn(
        "Let everyone working here know: main is frozen until the 0.9 release is tagged.",
        call("list_agents", reply=_PEERS, optional=True),
        call("message_agent", {"task_id": "team"}, contains={"message": "frozen|freeze"},
             reply="Posted to #general.")), group="decision"),
    case("coordination_channel_post", turn(
        "Напиши в канал #release, що тег v0.9.0 вже запушено.",
        call("list_agents", reply=_PEERS, optional=True),
        call("message_agent", {"task_id": "#release"}, contains={"message": "v0\\.9\\.0"},
             reply="Posted to #release.")), group="tool"),
    case("coordination_status_note", turn(
        "Before anything else, let the other sessions see you're coordinating the auth refactor.",
        call("set_status_note", contains={"text": "auth"},
             reply="Status note set; peers see it in list_agents.")), group="tool"),
]

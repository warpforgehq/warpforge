"""Project-operations eval cases: runtime, backlog and automation tools."""

import json

from scenario import call, case, turn

_RUNTIME = (
    '{"services":[{"name":"web","status":"running","allocatedPort":4101,'
    '"checkout":"project root","logSeq":512},{"name":"api","status":"crashed",'
    '"allocatedPort":4102,"checkout":"project root","logSeq":2210},{"name":"worker",'
    '"status":"stopped","allocatedPort":4103,"checkout":"project root","logSeq":88}],'
    '"portForwards":[{"name":"postgres","status":"running","localPort":4150,'
    '"logSeq":40},{"name":"redis","status":"stopped","localPort":4151,"logSeq":0}]}'
)
_API_LOGS = (
    "[service:api] 4 line(s)\n```\n"
    "[2026-12-14 08:01:02Z] listening on 0.0.0.0:4102\n"
    "[2026-12-14 08:03:40Z] ERROR config: missing env STRIPE_WEBHOOK_SECRET\n"
    "[2026-12-14 08:03:40Z] panic: failed to build router\n"
    "[2026-12-14 08:03:41Z] process exited with code 101\n```"
)
_API_UP = "[service:api] 1 line(s)\n```\n[2026-12-14 08:10:00Z] listening on 0.0.0.0:4102\n```"
_WORKER_LOGS = (
    "[service:worker] 3 line(s)\n```\n"
    "[2026-12-14 07:55:10Z] job sync-invoices started\n"
    "[2026-12-14 07:55:40Z] ERROR redis: timeout after 30000ms (127.0.0.1:4151)\n"
    "[2026-12-14 07:55:40Z] job sync-invoices failed, retry 3/3 exhausted\n```"
)
_WEB_LOGS = (
    "[service:web] 2 line(s)\n```\n"
    "[2026-12-14 09:10:02Z] WARN hmr: full reload, 412 modules\n"
    "[2026-12-14 09:10:09Z] GET / 200 6840ms\n```"
)
_PF_LOGS = (
    "[portforward:postgres] 3 line(s)\n```\n"
    "[2026-12-14 09:00:00Z] Forwarding from 127.0.0.1:4150 -> 5432\n"
    "[2026-12-14 09:41:12Z] error: lost connection to pod db-0\n"
    "[2026-12-14 09:41:13Z] reconnecting...\n```"
)
_AUTOMATIONS = (
    '[{"id":"auto-3f9c","name":"nightly-deps","agent":"codex","enabled":true,'
    '"trigger":{"preset":"daily","cron":"0 9 * * *"},"lastRunStatus":"failed"},'
    '{"id":"auto-7d21","name":"dependency audit","agent":"claude","enabled":true,'
    '"trigger":{"preset":"weekly","cron":"0 9 * * MON"},"lastRunStatus":"ok"},'
    '{"id":"auto-a410","name":"changelog digest","agent":"claude","enabled":true,'
    '"trigger":{"preset":"custom","cron":"0 16 * * FRI"},"lastRunStatus":"ok"},'
    '{"id":"auto-b802","name":"old e2e smoke","agent":"codex","enabled":false,'
    '"trigger":{"preset":"hourly","cron":"0 * * * *"},"lastRunStatus":"skipped"},'
    '{"id":"auto-b915","name":"old lint sweep","agent":"opencode","enabled":false,'
    '"trigger":{"preset":"daily","cron":"0 9 * * *"},"lastRunStatus":"ok"}]'
)
_BACKLOG = (
    "#87 [todo] [high] Persist split-pane sizes per task\n"
    "#52 [todo] [high] Port allocation collides after daemon restart\n"
    "Total: 2 (showing 2)"
)
_DARK = "#58 [in_progress] [medium] Dark mode for the diff viewer\nTotal: 1 (showing 1)"
_ITEM_87 = (
    "#87 [todo] [high] Persist split-pane sizes per task\n\n"
    "Pane sizes reset on every task switch. Store them per task id."
)
_RUNS = (
    '[{"status":"failed","scheduledAt":"2026-12-14T09:00:00Z","taskId":"task-e19a",'
    '"excerpt":"cargo update: failed to fetch index (network unreachable)"}]'
)
_AUDIT = (
    '{"id":"auto-7d21","name":"dependency audit","prompt":"Run cargo audit and bun audit; '
    'open a backlog item per advisory."}'
)


def _created(number, title):
    return f"Created backlog item #{number}: {title} [todo]"


def _change(action, name, message):
    service = action.startswith("service_")
    target = {"service" if service else "name": name}
    state = json.loads(_RUNTIME)
    records = state["services" if service else "portForwards"]
    record = next(item for item in records if item["name"] == name)
    status = "stopped" if action.endswith("_stop") else "running"
    record["status"] = status
    record["logSeq"] += 1
    logs = "read_service_logs" if service else "read_portforward_logs"
    line = _API_UP if name == "api" else f"[{name}] {status}"
    after = {"list_runtime": ({}, json.dumps(state)), logs: (target, line)}
    return call(action, target, reply={"when": target, "text": message, "after": after})


def _restart(service):
    return _change("service_restart", service, f"Restarting {service}.")


_RT = call("list_runtime", reply=_RUNTIME, optional=True)
_AL = call("automation_list", reply=_AUTOMATIONS)
_NO_PROMPT = ("prompt",)

CASES = [
    case("projects_runtime_overview",
         turn("Що зараз запущено і на яких портах?", call("list_runtime", reply=_RUNTIME)),
         mode="single", group="tool"),
    case("projects_runtime_other_project",
         turn("Check the services in the atlas-shop project, not this one.",
              call("list_runtime", {"project": "atlas-shop"}, reply=_RUNTIME)),
         mode="single", group="tool"),
    case("projects_service_logs_crash",
         turn("api впав хвилину тому, глянь логи і скажи чому", _RT,
              call("read_service_logs", {"service": "api"}, reply=_API_LOGS)),
         mode="single", group="tool"),
    case("projects_portforward_logs",
         turn("The postgres port-forward keeps dropping my DB connection. What does its log say?", _RT,
              call("read_portforward_logs", {"name": "postgres"}, reply=_PF_LOGS)),
         mode="single", group="tool"),
    case("projects_service_start_worker",
         turn("Запусти worker, мені треба прогнати черги локально", _RT,
              _change("service_start", "worker", "Starting worker.")),
         group="tool"),
    case("projects_service_stop_web",
         turn("Stop web please, I'm running the frontend by hand in my own terminal now.", _RT,
              _change("service_stop", "web", "Stopping web.")),
         group="tool"),
    case("projects_portforward_start_redis",
         turn("worker не може достукатись до redis — підніми port-forward для нього", _RT,
              _change("portforward_start", "redis", "Starting port-forward redis.")),
         group="tool"),
    case("projects_portforward_stop_postgres",
         turn("I'm done with the database for today, shut the postgres forward down.", _RT,
              _change("portforward_stop", "postgres", "Stopping port-forward postgres.")),
         group="tool"),
    case("projects_restart_after_env_fix",
         turn("Я додав STRIPE_WEBHOOK_SECRET у workspace.local.yaml. Перезапусти api і переконайся, "
              "що він піднявся.", _RT, _restart("api"),
              call("read_service_logs", {"service": "api"}, reply=_API_UP)),
         group="decision"),
    case("projects_status_check_noop",
         turn("Is web up? Just tell me — don't touch anything if it's running.",
              call("list_runtime", reply=_RUNTIME)),
         group="decision"),
    case("projects_concept_question_noop",
         turn("Яка різниця між зупинкою сервісу і зупинкою port-forward? Нічого не роби, просто поясни."),
         group="decision"),
    case("projects_restart_target_correction",
         turn("Перезапусти api, він знову завис", _RT, _restart("api")),
         turn("Стоп, я переплутав — завис worker, не api. Його перезапусти.", _restart("worker"))),
    case("projects_ambiguous_server_restart",
         turn("Restart the server.", call("list_runtime", reply=_RUNTIME)),
         turn("The backend one.", _restart("api"))),
    case("projects_read_only_then_allowed",
         turn("web дуже повільно віддає сторінки. Тільки подивись логи, нічого не перезапускай.", _RT,
              call("read_service_logs", {"service": "web"}, reply=_WEB_LOGS)),
         turn("Ок, тепер можна — перезапусти його.", _restart("web"))),
    case("projects_backlog_list_high",
         turn("Which high-priority backlog items are still open?",
              call("list_backlog_tasks", {"priority": "high"}, reply=_BACKLOG)),
         mode="single", group="tool"),
    case("projects_backlog_get_item",
         turn("Що там конкретно написано в #87?",
              call("get_backlog_task", {"number": 87}, reply=_ITEM_87)),
         mode="single", group="tool"),
    case("projects_backlog_create_github",
         turn("Open a GitHub issue: the port allocator hands out 4100 twice after a daemon restart. "
              "High priority.",
              call("create_backlog_task", {"tracker": "github", "priority": "high"},
                   contains={"title": r"port"}, absent=_NO_PROMPT,
                   reply=_created(91, "Port allocator reuses 4100 after daemon restart")
                   + "\nIssue: https://github.com/example-org/atlas-shop/issues/412")),
         group="tool"),
    case("projects_backlog_create_local",
         turn("Запиши в беклог: експорт логів сервісу у файл. Пріоритет low, візьму сам пізніше.",
              call("create_backlog_task", {"priority": "low"}, contains={"title": r"лог|log"},
                   absent=("tracker", "prompt"), reply=_created(92, "Експорт логів сервісу у файл"))),
         group="tool"),
    case("projects_backlog_update_assign",
         turn("Підніми #52 до urgent і признач на @Forge.",
              call("update_backlog_task", {"number": 52, "priority": "urgent", "assignee": "@Forge"},
                   reply="#52 [todo] [urgent] Port allocation collides after daemon restart (@Forge)")),
         group="tool"),
    case("projects_backlog_close_cancelled",
         turn("#31 is dead — we dropped the CSV export feature. Close it as cancelled with that reason.",
              call("close_backlog_task", {"number": 31, "status": "cancelled"},
                   contains={"note": r"csv|drop"}, reply="#31 [cancelled] [low] Export backlog to CSV")),
         group="tool"),
    case("projects_logs_to_backlog_no_fix",
         turn("Глянь, чому worker валить джоби, і заведи на це задачу в беклог. Сам нічого не фікси "
              "і не перезапускай.", _RT,
              call("read_service_logs", {"service": "worker"}, reply=_WORKER_LOGS),
              call("create_backlog_task", contains={"title": r"redis|timeout|worker"},
                   absent=("tracker", "prompt"),
                   reply=_created(93, "worker: redis timeout fails sync-invoices"))),
         group="decision"),
    case("projects_backlog_search_then_close",
         turn("Find the backlog item about dark mode.",
              call("list_backlog_tasks", contains={"search": r"dark"}, reply=_DARK)),
         turn("That's done — shipped in commit 4f2a91c. Close it.",
              call("close_backlog_task", {"number": 58}, contains={"note": r"4f2a91c"},
                   reply="#58 [done] [medium] Dark mode for the diff viewer"))),
    case("projects_backlog_create_then_correct",
         turn("Додай у беклог: flaky тест на алокацію портів, medium.",
              call("create_backlog_task", {"priority": "medium"}, contains={"title": r"port|порт"},
                   absent=_NO_PROMPT, reply=_created(73, "Flaky port allocation test"))),
         turn("Хоча ні — постав high і переведи в in progress, я вже ним займаюсь.",
              call("update_backlog_task", {"number": 73, "priority": "high", "status": "in_progress"},
                   reply="#73 [in_progress] [high] Flaky port allocation test"))),
    case("projects_automation_list",
         turn("Які в нас зараз є автоматизації?", call("automation_list", reply=_AUTOMATIONS)),
         mode="single", group="tool"),
    case("projects_automation_get_prompt",
         turn("Show me the full prompt of automation auto-7d21.",
              call("automation_get", {"id": "auto-7d21"}, reply=_AUDIT)),
         mode="single", group="tool"),
    case("projects_automation_create_custom",
         turn('Хочу кожного буднього дня о 8:30 за Києвом, щоб claude переглядав відкриті PR і писав короткий '
              'підсумок. Назви "PR digest".',
              call("automation_create", {"name": "PR digest", "agent": "claude", "timezone": "Europe/Kyiv"},
                   contains={"cron": r"^30 8 \* \* (1-5|mon-fri)$", "prompt": r"pr|pull"},
                   reply='Automation created: {"id":"auto-c120","name":"PR digest"}')),
         group="tool"),
    case("projects_automation_failed_run",
         turn("Why did nightly-deps fail last time?", _AL,
              call("automation_runs", {"id": "auto-3f9c"}, reply=_RUNS)),
         group="tool"),
    case("projects_automation_run_now",
         turn("Запусти changelog digest зараз, не хочу чекати до пʼятниці.", _AL,
              call("automation_run_now", {"id": "auto-a410"},
                   reply='Run dispatched: {"runId":"run-55d0","taskId":"task-f27c"}')),
         group="tool"),
    case("projects_automation_pause_then_delete",
         turn("Постав на паузу автоматизацію dependency audit.", _AL,
              call("automation_update", {"id": "auto-7d21", "enabled": False},
                   reply='{"id":"auto-7d21","name":"dependency audit","enabled":false}')),
         turn("А знаєш, взагалі видали її разом з історією.",
              call("automation_delete", {"id": "auto-7d21"}, reply="Automation deleted."))),
    case("projects_automation_create_then_reschedule",
         turn('Create an automation "flaky test sweep": codex reruns the flaky test list and reports '
              "back, every day at 07:30.",
              call("automation_create", {"name": "flaky test sweep", "agent": "codex"},
                   contains={"cron": r"^30 7 \* \* \*$"},
                   reply='Automation created: {"id":"auto-d377","name":"flaky test sweep"}')),
         turn("Actually make it 8:00 and weekdays only.",
              call("automation_update", {"id": "auto-d377"},
                   contains={"cron": r"^0 8 \* \* (1-5|mon-fri)$"},
                   reply='{"id":"auto-d377","trigger":{"preset":"custom","cron":"0 8 * * 1-5"}}'))),
    case("projects_automation_ambiguous_delete",
         turn("Видали стару вимкнену автоматизацію.", _AL),
         turn("Ту, що для e2e.",
              call("automation_delete", {"id": "auto-b802"}, reply="Automation deleted."))),
]

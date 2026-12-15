"""Eval cases for the context tools: shared memory, the in-app browser and HTML rendering."""

from scenario import call, case, turn

_LOGIN_FORM = (
    '- heading "Sign in" [e1]\n- textbox "Email" [e3]\n- textbox "Password" [e4]\n'
    '- button "Sign in" [e5]'
)
_ADR_HITS = (
    '[{"id":"mem_8d21","kind":"fact","content":"Daemon WebSocket listens on 61813"}]'
)
_STAGING_HITS = (
    '[{"id":"mem_31aa","kind":"fact","content":"Staging deploy runs from the release branch"},'
    '{"id":"mem_31ab","kind":"fact","content":"Staging deploy needs VPN to staging.example.test"}]'
)
_PROPOSALS = (
    '[{"id":12,"type":"merge","target_ids":["mem_10","mem_11"],"reason":"duplicate"},'
    '{"id":13,"type":"delete","target_ids":["mem_19"],"reason":"looks stale"}]'
)
_PREVIEW_OK = '{"contentHeight":280,"console":[]}'
_PREVIEW_ERR = (
    '{"contentHeight":40,"console":["Uncaught ReferenceError: data is not defined at line 12"]}'
)

CASES = [
    case(
        "context_tools_store_project_gotcha",
        turn(
            "Запам'ятай для цього проєкту: тести портів у cargo test падають паралельно, "
            "їх треба ганяти з --test-threads=1.",
            call("memory_search", optional=True, reply="[]"),
            call("memory_store", {"kind": "gotcha", "scope": "project"}, contains={"content": r"test-threads=1"},
                 reply='{"id":"mem_5e02"}'),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_store_global_preference",
        turn(
            "Remember this for every project, not just this one: I want commit subjects "
            "under 60 characters, no body.",
            call("memory_search", optional=True, reply="[]"),
            call("memory_store", {"scope": "global", "kind": "preference"},
                 contains={"content": r"60"}, reply='{"id":"mem_g07"}'),
        ),
        group="tool",
    ),
    case(
        "context_tools_search_before_answering",
        turn(
            "Який порт ми вирішили дати mock auth серверу? Глянь у пам'яті, не вгадуй.",
            call("memory_search", contains={"query": r"auth|порт|port"},
                 reply='[{"id":"mem_a4","kind":"decision","content":"Mock auth server uses port 4010"}]'),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_update_stale_fact",
        turn(
            "У пам'яті записано, що демон слухає 61813. Це вже неправда, тепер 61814 — виправ запис.",
            call("memory_search", contains={"query": r"61813|daemon|демон|websocket"}, reply=_ADR_HITS),
            call("memory_update", {"id": "mem_8d21"}, contains={"content": r"61814"}),
        ),
        group="decision",
    ),
    case(
        "context_tools_delete_after_review",
        turn(
            "Покажи, що є в пам'яті про staging deploy.",
            call("memory_search", contains={"query": r"staging"}, reply=_STAGING_HITS),
        ),
        turn(
            "Другий запис хибний, VPN давно не потрібен. Видали його.",
            call("memory_delete", {"id": "mem_31ab"}),
        ),
        group="decision",
    ),
    case(
        "context_tools_list_project_decisions",
        turn(
            "List every decision we've stored for this project.",
            call("memory_list", {"kind": "decision", "scope": "project"},
                 reply='[{"id":"mem_d1","kind":"decision","content":"Use sqlite for the memory store"}]'),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_memory_stats",
        turn(
            "Is project-scoped memory even turned on here? How many entries do we have?",
            call("memory_stats", reply='{"global":14,"project":37,"scopes":["global","project"]}'),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_dream_dry_run",
        turn(
            "Знайди дублікати й застарілі записи в пам'яті, але нічого не записуй у лог — "
            "тільки покажи, що пропонуєш.",
            call("memory_dream", {"dry_run": True},
                 reply='[{"type":"merge","target_ids":["mem_10","mem_11"],"reason":"duplicate"}]'),
        ),
        group="tool",
    ),
    case(
        "context_tools_resolve_compaction",
        turn(
            "Які compaction пропозиції зараз висять?",
            call("memory_list_compaction", reply=_PROPOSALS),
        ),
        turn(
            "12 підтверджую, а 13 відхили — той запис ще актуальний.",
            call("memory_resolve_compaction", {"id": 12, "approve": True}),
            call("memory_resolve_compaction", {"id": 13, "approve": False}),
        ),
        group="decision",
    ),
    case(
        "context_tools_add_edge",
        turn(
            "Link mem_a1 to mem_b2: the new port decision supersedes the old one.",
            call("memory_addEdge", {"src_id": "mem_a1", "dst_id": "mem_b2"},
                 contains={"relation": r"supersed"}),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_list_edges",
        turn(
            "Що пов'язано з mem_4c0e?",
            call("memory_edges", {"id": "mem_4c0e"},
                 reply='[{"src_id":"mem_4c0e","dst_id":"mem_9f","relation":"supersedes"}]'),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_no_store_ephemeral",
        turn(
            "Just for this chat, call the auth refactor branch 'alpha'. Don't save that "
            "anywhere, it's a throwaway name.",
        ),
        group="decision",
    ),
    case(
        "context_tools_store_then_revise",
        turn(
            "Запам'ятай рішення: у цьому репо мерджимо PR тільки squash.",
            call("memory_search", optional=True, reply="[]"),
            call("memory_store", {"kind": "decision", "scope": "project"}, contains={"content": r"squash"},
                 reply='{"id":"mem_77"}'),
        ),
        turn(
            "Ой, ні, ми передумали — тепер rebase merge, squash не використовуємо.",
            call("memory_update", {"id": "mem_77"}, contains={"content": r"rebase"}),
        ),
        group="decision",
    ),
    case(
        "context_tools_explain_without_tools",
        turn("Коротко: коли краще memory_update, а коли новий memory_store?"),
        mode="single",
        group="decision",
    ),
    case(
        "context_tools_browser_fill_then_submit",
        turn(
            "Відкрий http://localhost:4001/login і заповни demo@example.test / demo-pass. "
            "Sign in поки не тисни.",
            call("list_runtime", optional=True, reply="web: running on 4001"),
            call("browser_navigate", contains={"url": r"localhost:4001/login"},
                 reply="Loaded http://localhost:4001/login"),
            call("browser_snapshot", reply=_LOGIN_FORM),
            call("browser_type", {"ref": "e3", "text": "demo@example.test"}, off=("submit",)),
            call("browser_type", {"ref": "e4", "text": "demo-pass"}, off=("submit",)),
        ),
        turn(
            "Ок, тепер логінься.",
            call("browser_click", {"ref": "e5"}, reply="URL changed to /dashboard"),
        ),
        mode="single",
        group="decision",
    ),
    case(
        "context_tools_browser_console",
        turn(
            "The dashboard tab is blank white. What's the page complaining about?",
            call("browser_console",
                 reply="error: Uncaught TypeError: cannot read 'map' of undefined (Chart.tsx:41)"),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_browser_screenshot",
        turn(
            "Зроби скрін того, що зараз відкрито в браузері.",
            call("browser_screenshot", reply="[image]"),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_browser_read_section",
        turn(
            "Open https://docs.example.test/api-guide and tell me only what the Rate limits "
            "section says.",
            call("browser_navigate", {"url": "https://docs.example.test/api-guide"},
                 reply="Loaded https://docs.example.test/api-guide"),
            call("browser_snapshot", {"headings": True},
                 reply='- h2 "Authentication" [e9]\n- h2 "Rate limits" [e14]\n- h2 "Errors" [e20]'),
            call("browser_snapshot", contains={"scope": r"rate limits|e14"},
                 reply="Rate limits: 120 requests per minute per token; 429 with Retry-After."),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_browser_wait_export",
        turn(
            "У відкритому звіті натисни Export CSV і дочекайся, поки зникне 'Generating…'.",
            call("browser_snapshot", {"interactive": True},
                 reply='- button "Export CSV" [e7]\n- button "Share" [e8]'),
            call("browser_click", {"ref": "e7"}, reply='status: "Generating…"'),
            call("browser_wait", contains={"gone": r"generating"}, reply='"Generating…" is gone'),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_browser_scroll_bottom",
        turn(
            "Прокрути список замовлень до самого низу, щоб довантажилось усе.",
            call("browser_scroll", {"to": "bottom"}, reply="Reached the bottom; 240 rows loaded"),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_browser_escape_dialog",
        turn(
            "Close that cookie popup with Escape.",
            call("browser_press", {"key": "Escape"}, reply="dialog closed"),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_browser_select_region",
        turn(
            "На сторінці налаштувань, яка відкрита, вистав регіон EU-West у дропдауні. Нічого не зберігай.",
            call("browser_snapshot", {"interactive": True},
                 reply='- combobox "Region" [e8]\n- button "Save" [e9]'),
            call("browser_type", {"ref": "e8", "text": "EU-West"}, off=("submit",)),
        ),
        mode="single",
        group="decision",
    ),
    case(
        "context_tools_browser_cart_no_order",
        turn(
            "Go to https://shop.example.test/item/42 and add it to the cart. Do not place the order.",
            call("browser_navigate", {"url": "https://shop.example.test/item/42"},
                 reply="Loaded https://shop.example.test/item/42"),
            call("browser_snapshot", reply='- button "Add to cart" [e6]\n- button "Buy now" [e7]'),
            call("browser_click", {"ref": "e6"}, reply='status: "Added to cart (1)"'),
        ),
        mode="single",
        group="decision",
    ),
    case(
        "context_tools_render_latency_chart",
        turn(
            "Покажи графіком p95 latency за тиждень: Mon 120, Tue 135, Wed 180, Thu 140, "
            "Fri 210, Sat 95, Sun 90 (ms).",
            call("render_preview", contains={"html": r"210"}, reply=_PREVIEW_OK),
            call("render_html", {"height": 280}, contains={"html": r"210"}),
        ),
        mode="single",
        group="tool",
    ),
    case(
        "context_tools_preview_fix_then_render",
        turn(
            "Render a small table of the three services and their ports: web 4001, api 4002, "
            "worker 4003.",
            call("render_preview", contains={"html": r"4003"}, reply=_PREVIEW_ERR),
            call("render_preview", contains={"html": r"4003"}, reply=_PREVIEW_OK),
            call("render_html", {"height": 280}, contains={"html": r"4003"}),
        ),
        mode="single",
        group="decision",
    ),
    case(
        "context_tools_preview_phone_only",
        turn(
            "Зверстай мокап картки тарифу (Pro, $12/міс) і перевір, як він виглядає на "
            "телефоні. Мені поки не показуй.",
            call("render_preview", contains={"width": r"^(3[2-9][0-9]|4[0-4][0-9])$", "html": r"12"},
                 reply=_PREVIEW_OK),
        ),
        mode="single",
        group="decision",
    ),
    case(
        "context_tools_chart_then_table",
        turn(
            "Show error counts per service as a bar chart: web 4, api 17, worker 2.",
            call("render_preview", contains={"html": r"17"}, reply=_PREVIEW_OK),
            call("render_html", {"height": 280}, contains={"html": r"17"}),
        ),
        turn(
            "Actually make it a plain table instead of bars.",
            call("render_preview", contains={"html": r"<table"},
                 reply='{"contentHeight":160,"console":[]}'),
            call("render_html", {"height": 160}, contains={"html": r"<table"}),
        ),
        mode="single",
        group="decision",
    ),
    case(
        "context_tools_bug_then_remember",
        turn(
            "Відкрий http://localhost:4002/settings і глянь, чому падає сторінка.",
            call("list_runtime", optional=True, reply="api: running on 4002"),
            call("browser_navigate", contains={"url": r"localhost:4002/settings"},
                 reply="Loaded http://localhost:4002/settings"),
            call("browser_console",
                 reply="error: Missing VITE_TENANT; settings page requires it in .env.local"),
        ),
        turn(
            "Запиши це як gotcha в пам'ять проєкту, щоб інші сесії не наступали.",
            call("memory_search", optional=True, reply="[]"),
            call("memory_store", {"kind": "gotcha", "scope": "project"}, contains={"content": r"VITE_TENANT"}),
        ),
        mode="single",
        group="decision",
    ),
    case(
        "context_tools_memory_then_browse",
        turn(
            "Перед тим як відкривати https://staging.example.test, глянь у пам'яті, "
            "який тестовий tenant ми там використовуємо, і відкрий його сторінку.",
            call("memory_search", contains={"query": r"tenant|staging"},
                 reply='[{"id":"mem_t3","kind":"fact","content":"Staging test tenant: acme-qa"}]'),
            call("browser_navigate", contains={"url": r"staging\.example\.test.*acme-qa"},
                 reply="Loaded https://staging.example.test/t/acme-qa"),
        ),
        mode="single",
        group="decision",
    ),
]

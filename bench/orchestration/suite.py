"""Combine the original hand-graded checks with declarative scenarios."""
import context_tools
import coordination
import projects
from cases import CASES as CORE, READ_ONLY, grade
from scenario import case, check_scenario, grade_turn

CASES = {key: case(key, step, mode=step["mode"], group="core") for key, step in CORE.items()}
for item in coordination.CASES + projects.CASES + context_tools.CASES:
    if item["id"] in CASES:
        raise ValueError(f"duplicate case {item['id']}")
    CASES[item["id"]] = item


def check_suite(fixture):
    for item in CASES.values():
        check_scenario(item, fixture[item["mode"]]["tools"])
    required = {e["name"] for item in CASES.values() for step in item["turns"]
                for e in step.get("expected", []) if not e["optional"]}
    catalog = {tool["name"] for mode in ("single", "orchestrator") for tool in fixture[mode]["tools"]}
    missing = catalog - {"create_task"} - required
    if missing:
        raise ValueError(f"missing dedicated scenarios for {sorted(missing)}")
    return len(required)


def score(item, turns):
    errors = []
    if len(turns) != len(item["turns"]):
        raise RuntimeError("incomplete scenario")
    for number, (step, calls) in enumerate(zip(item["turns"], turns), 1):
        problems = [error for call in calls for error in call["errors"]]
        problems.extend(grade(item["id"], calls) if item["group"] == "core" else grade_turn(step, calls))
        errors.extend(f"turn {number}: {problem}" for problem in problems)
    return errors


# Only for diagnostics. Never drop malformed calls, expected reads, inbox drains,
# mutating tools or actions that navigate away from the current browser page.
LOOKUPS = READ_ONLY | {
    "memory_search", "memory_stats", "memory_list", "memory_edges", "memory_list_compaction",
    "browser_snapshot", "browser_console", "browser_screenshot",
}


def extra_reads_only(item, turns):
    """Would removing unrequested lookups alone turn this failure into a pass?"""
    filtered = []
    for step, calls in zip(item["turns"], turns):
        filtered.append([c for c in calls if c["errors"] or c["name"] not in LOOKUPS
                         or c["name"] in step["replies"]])
    return filtered != turns and not score(item, filtered)

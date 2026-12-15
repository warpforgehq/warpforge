"""Compare tool choices with one model and identical tools on both sides."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys
import time

sys.dont_write_bytecode = True

from suite import CASES, check_suite, extra_reads_only, score
from harness import AGENTS, digest, export, git, prefixes, run_sequence


def positive(text):
    number = int(text)
    if number < 1:
        raise argparse.ArgumentTypeError("expected a positive integer")
    return number


def arguments(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--against", help="Git revision with earlier prompt blocks")
    parser.add_argument("--agent", choices=AGENTS, default="codex")
    parser.add_argument("--simulate", action="store_true", help="Claude text-only decisions, no MCP server")
    parser.add_argument("--model", help="Model ID (provider/model for OpenCode)")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--case", dest="cases", action="append", choices=CASES, metavar="ID",
                           help="select one scenario; repeat to add more")
    selection.add_argument("--group", choices=["core", "decision", "tool", "multi", "all"],
                           help="select a scenario group (default: core; use all for the full suite)")
    parser.add_argument("--list", action="store_true",
                        help="list matching cases without a live run (all cases when no selection is given)")
    parser.add_argument("--samples", type=positive, default=1)
    parser.add_argument("--jobs", type=positive, default=1)
    parser.add_argument("--timeout", type=positive, default=90, help="seconds per turn")
    parser.add_argument("--out", type=Path, help="write JSONL to a new file")
    parser.add_argument("--live", action="store_true", help="send synthetic turns to the selected CLI")
    args = parser.parse_args(argv)
    if args.simulate and args.agent != "claude":
        parser.error("--simulate requires --agent claude")
    if not args.model:
        args.model = {"claude": "opus", "codex": "gpt-6-luna",
                      "opencode": AGENTS["opencode"].DEFAULT_MODEL}[args.agent]
    return args


def select_cases(args):
    if args.cases:
        return list(dict.fromkeys(args.cases))
    if args.group:
        return [key for key, case in CASES.items()
                if args.group == "all" or case["group"] == args.group]
    if args.list:
        return list(CASES)
    return [key for key, case in CASES.items() if case["group"] == "core"]


def measure(args, fixture, variants, trial):
    case_id, sample, variant = trial
    case = CASES[case_id]
    mode = case["mode"]
    prefix = variants[variant][mode]
    tools = fixture[mode]["tools"]
    row = dict(case=case_id, sample=sample, variant=variant, mode=mode,
               prefix_hash=digest(prefix), prefix_chars=len(prefix), tools_hash=digest(tools))
    start = time.monotonic()
    try:
        traces, usage = run_sequence(prefix, tools, case["turns"], args.model, args.timeout,
                                     args.agent, args.simulate)
        errors = score(case, traces)
        calls = [dict(call, turn=i) for i, trace in enumerate(traces, 1) for call in trace]
        row.update(group=case["group"], turns=len(traces),
                   extra_reads_only=bool(errors) and extra_reads_only(case, traces))
        row.update(status="fail" if errors else "pass", calls=calls, errors=errors, usage=usage)
    except (OSError, RuntimeError, subprocess.TimeoutExpired, json.JSONDecodeError) as error:
        row.update(status="error", errors=[str(error)])
    return dict(row, seconds=round(time.monotonic() - start, 2))


def summarize(rows, variants):
    for name in variants:
        group = [r for r in rows if r["variant"] == name]
        errors = sum(r["status"] == "error" for r in group)
        passed = sum(r["status"] == "pass" for r in group)
        extra = sum(r.get("extra_reads_only", False) for r in group)
        print(f"{name}  {passed}/{len(group)-errors} passed, {errors} errors, "
              f"{extra} failures from extra reads alone")
        usage = [r["usage"] for r in group if "usage" in r]
        costs = [turn["cost"] for u in usage for turn in u.get("turns", [u]) if "cost" in turn]
        if costs:
            print(f"OpenCode reported ${sum(costs):.4f} for completed scenarios")
    if len(variants) == 2:
        pairs = {}
        for r in rows:
            pairs.setdefault((r["case"], r["sample"]), {})[r["variant"]] = r["status"]
        for before, after, label in [("pass", "fail", "regressions"), ("fail", "pass", "improvements")]:
            matches = [f"{case}#{i}" for (case, i), pair in pairs.items()
                       if pair == {"baseline": before, "current": after}]
            print(label, ", ".join(matches) or "none")
    if any(r["status"] == "error" for r in rows):
        return 2
    return int(any(r["status"] == "fail" and r["variant"] == "current" for r in rows))


def main():
    args = arguments()
    revision = git("rev-parse", "--verify", "--end-of-options", args.against + "^{commit}") if args.against else None
    fixture = export()
    variants = prefixes(fixture, revision)
    coverage = check_suite(fixture)
    selected = select_cases(args)
    print(f"Full suite requires {coverage} tools (deprecated create_task excluded).")
    if args.list:
        for key in selected:
            item = CASES[key]
            print(key, item["group"], item["mode"], len(item["turns"]))
        return 0
    trials = []
    for sample in range(1, args.samples + 1):
        for index, case_id in enumerate(selected):
            # Alternate the first arm so warm-up is not always charged to the same prompt.
            order = list(variants)
            if (sample + index) % 2 == 0:
                order.reverse()
            trials.extend((case_id, sample, variant) for variant in order)
    transport = "simulation" if args.simulate else "mcp"
    turns = sum(len(CASES[key]["turns"]) for key, _, _ in trials)
    print(f"{len(selected)} cases, {turns} turns, {args.agent}/{args.model}, {transport}, baseline {revision or 'off'}", flush=True)
    for label, blocks in variants.items():
        print(label, {mode: len(value) for mode, value in blocks.items()})
    if not args.live:
        print(f"Offline check only. Add --live to use {args.agent}.")
        return 0
    metadata = dict(head=git("rev-parse", "HEAD"), against=revision, model=args.model,
                    agent=args.agent, transport=transport,
                    cli_version=subprocess.check_output([args.agent, "--version"], text=True).strip(),
                    cases_hash=digest(CASES), effort="default" if args.agent == "opencode" else "low")
    rows = []
    out = args.out.open("x") if args.out else None
    try:
        with ThreadPoolExecutor(max_workers=args.jobs) as pool:
            for start in range(0, len(trials), args.jobs):
                batch = trials[start:start+args.jobs]
                for row in pool.map(lambda t: measure(args, fixture, variants, t), batch):
                    rows.append(row)
                    if out:
                        print(json.dumps({**metadata, **row}, ensure_ascii=False), file=out, flush=True)
                    tools = " ".join(c["name"] for c in row.get("calls", []))
                    print(row["case"], row["sample"], row["variant"], row["status"],
                          tools, *row["errors"], flush=True)
                if all(r["status"] == "error" for r in rows[-len(batch):]):
                    print("Stopping after a batch of infrastructure errors.", file=sys.stderr)
                    break
    finally:
        if out:
            out.close()
    return summarize(rows, variants)


if __name__ == "__main__":
    sys.exit(main())

"""Compare tool choices with one model and identical tools on both sides."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys
import time

sys.dont_write_bytecode = True

from cases import CASES, grade
from harness import AGENTS, digest, export, git, prefixes, run_turn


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
    parser.add_argument("--model", help="Defaults to gpt-6-luna for Codex or opus for Claude")
    parser.add_argument("--case", dest="cases", action="append", choices=CASES)
    parser.add_argument("--samples", type=positive, default=1)
    parser.add_argument("--jobs", type=positive, default=1)
    parser.add_argument("--timeout", type=positive, default=90, help="seconds per turn")
    parser.add_argument("--out", type=Path, help="write JSONL to a new file")
    parser.add_argument("--live", action="store_true", help="send synthetic turns to the selected CLI")
    args = parser.parse_args(argv)
    if args.simulate and args.agent != "claude":
        parser.error("--simulate requires --agent claude")
    if not args.model:
        args.model = "opus" if args.agent == "claude" else "gpt-6-luna"
    return args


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
        calls, usage = run_turn(prefix, tools, case, args.model, args.timeout, args.agent, args.simulate)
        errors = [error for call in calls for error in call["errors"]]
        errors.extend(grade(case_id, calls))
        row.update(status="fail" if errors else "pass", calls=calls, errors=errors, usage=usage)
    except (OSError, RuntimeError, subprocess.TimeoutExpired, json.JSONDecodeError) as error:
        row.update(status="error", errors=[str(error)])
    return dict(row, seconds=round(time.monotonic() - start, 2))


def summarize(rows, variants):
    for name in variants:
        group = [r for r in rows if r["variant"] == name]
        errors = sum(r["status"] == "error" for r in group)
        passed = sum(r["status"] == "pass" for r in group)
        print(f"{name}  {passed}/{len(group)-errors} passed, {errors} errors")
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
    selected = list(dict.fromkeys(args.cases or CASES))
    trials = []
    for sample in range(1, args.samples + 1):
        for index, case_id in enumerate(selected):
            case = CASES[case_id]
            names = {t["name"] for t in fixture[case["mode"]]["tools"]}
            missing = case["replies"].keys() - names
            if missing:
                raise ValueError(f"{case_id} uses unavailable tools {missing}")
            # Alternate the first arm so warm-up is not always charged to the same prompt.
            order = list(variants)
            if (sample + index) % 2 == 0:
                order.reverse()
            trials.extend((case_id, sample, variant) for variant in order)
    transport = "simulation" if args.simulate else "mcp"
    print(f"{len(selected)} cases, {len(trials)} turns, {args.agent}/{args.model}, {transport}, baseline {revision or 'off'}", flush=True)
    for label, blocks in variants.items():
        print(label, {mode: len(value) for mode, value in blocks.items()})
    if not args.live:
        print(f"Offline check only. Add --live to use {args.agent}.")
        return 0
    metadata = dict(head=git("rev-parse", "HEAD"), against=revision, model=args.model,
                    agent=args.agent, transport=transport,
                    cli_version=subprocess.check_output([args.agent, "--version"], text=True).strip(),
                    cases_hash=digest(CASES), effort="low")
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

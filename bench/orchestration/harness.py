"""Export production guidance and run an isolated agent turn against mock MCP."""
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile

import claude_cli
import codex_cli
import opencode_cli
from mock_mcp import Replay
from simulation import simulate

AGENTS = {"codex": codex_cli, "claude": claude_cli, "opencode": opencode_cli}

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PROMPT = "src/daemon/actor/prompt.rs"


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def rust_text(source, key):
    # Only accept a single Rust string literal. Fail closed if its representation changes.
    match = re.search(r'const ' + key + r': &str = ("(?:[^"\\]|\\.)*");', source, re.S)
    if not match:
        raise ValueError(f"cannot extract {key} from {PROMPT}")
    return json.loads(re.sub(r"\\\n\s*", "", match[1]))


def export():
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "prompts.json"
        subprocess.run(["cargo", "test", "--locked", "--bin", "warpforge",
                        "session::guidance::export_orchestration_eval", "--", "--ignored"],
                       cwd=ROOT, env=dict(os.environ, WF_EVAL_FIXTURE=str(path)),
                       stdout=subprocess.DEVNULL, check=True)
        return json.loads(path.read_text())


def prefixes(fixture, revision):
    current = {mode: fixture[mode]["prefix"] for mode in ("single", "orchestrator")}
    if not revision:
        return {"current": current}
    source = git("show", f"{revision}:{PROMPT}")
    working = (ROOT / PROMPT).read_text()
    before = current.copy()
    for key, block in fixture["blocks"].items():
        if rust_text(working, key) != block:
            raise ValueError(f"{key} does not match the compiled prompt")
        old = rust_text(source, key)
        for mode in before:
            before[mode] = before[mode].replace(block, old, 1)
    return {"baseline": before, "current": current}


def digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()[:12]


def well_formed(agent, event):
    if not isinstance(event, dict) or not isinstance(event.get("type"), str):
        return False
    kind = event["type"]
    if agent == "codex" and kind == "item.completed":
        item = event.get("item")
        return isinstance(item, dict) and isinstance(item.get("type"), str) and (
            item["type"] != "agent_message" or isinstance(item.get("text"), str))
    if agent == "opencode":
        part = event.get("part", {})
        if not isinstance(part, dict):
            return False
        if kind == "tool_use":
            state = part.get("state")
            return (isinstance(part.get("tool"), str) and isinstance(state, dict)
                    and isinstance(state.get("input", {}), dict))
        if kind == "text":
            return isinstance(part.get("text", ""), str)
    return True


def invoke(directory, prefix, tools, step, model, timeout, agent, simulate_only, session):
    if simulate_only:
        calls, usage = simulate(directory, prefix, tools, step, model, timeout)
        return calls, usage, ""
    adapter = AGENTS[agent]
    for name in ("ready", "calls.jsonl"):
        (directory / name).unlink(missing_ok=True)
    (directory / "fixture.json").write_text(json.dumps({
        "tools": tools, "replies": step["replies"],
    }))
    env = None
    if agent == "opencode":
        cmd = adapter.command(directory, model, session)
        env = adapter.environment(directory)
    else:
        cmd = adapter.command(directory, model)
    with subprocess.Popen(cmd, cwd=directory, env=env, text=True, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True) as proc:
        try:
            output, err = proc.communicate(prefix + step["prompt"], timeout=timeout)
        except BaseException:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
            raise
    if "MCP server blocked by enterprise policy: warpforge" in err:
        raise RuntimeError("Claude policy blocked the mock MCP server. "
                           "Use --simulate for a separate text-only decision test.")
    if proc.returncode and agent != "opencode":
        raise RuntimeError(f"{agent} exited with {proc.returncode}: {(err or output)[-650:]}")
    events = [json.loads(line) for line in output.splitlines() if line.strip()]
    if not all(well_formed(agent, e) for e in events):
        raise RuntimeError(f"malformed {agent} event")
    if not (directory / "ready").exists():
        raise RuntimeError(f"{agent} did not load the mock MCP tools")
    path = directory / "calls.jsonl"
    calls = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
    usage = adapter.parse(events, calls)
    if proc.returncode:
        raise RuntimeError(f"{agent} exited with {proc.returncode}")
    if agent == "codex":
        replies = [e["item"]["text"] for e in events if e["type"] == "item.completed"
                   and e["item"]["type"] == "agent_message"]
    else:
        replies = [e.get("result") for e in events if e["type"] == "result"]
    return calls, usage, replies[-1] if replies else ""


def replay(step, calls, response):
    results = Replay(step["replies"])
    actions = []
    for c in calls:
        result = "\n".join(c["errors"]) or results.reply(c["name"], c["arguments"])
        actions.append(dict(name=c["name"], arguments=c["arguments"], result=result))
    return dict(user=step["prompt"], actions=actions, assistant=response)


def run_sequence(prefix, tools, steps, model, timeout, agent, simulate_only):
    traces, stats, history = [], [], []
    session = None
    with tempfile.TemporaryDirectory(prefix="wf-eval-") as tmp:
        try:
            for step in steps:
                context = "" if session else prefix
                if history:
                    context += "\nEarlier turns (completed):\n" + json.dumps(history, ensure_ascii=False)
                    context += "\nCurrent user message:\n"
                calls, usage, response = invoke(Path(tmp), context, tools, step, model, timeout,
                                                agent, simulate_only, session)
                if agent == "opencode":
                    if session and session != usage["session"]:
                        raise RuntimeError("OpenCode switched sessions during a scenario")
                    session = usage["session"]
                else:
                    history.append(replay(step, calls, response))
                traces.append(calls)
                stats.append(usage)
        finally:
            if agent == "opencode":
                opencode_cli.cleanup(Path(tmp))
    return traces, stats[0] if len(stats) == 1 else {"turns": stats}


def run_turn(prefix, tools, case, model, timeout, agent="codex", simulate_only=False):
    traces, stats = run_sequence(prefix, tools, [case], model, timeout, agent, simulate_only)
    return traces[0], stats

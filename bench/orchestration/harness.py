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
from simulation import simulate

AGENTS = {"codex": codex_cli, "claude": claude_cli}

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


def run_turn(prefix, tools, case, model, timeout, agent="codex", simulate_only=False):
    with tempfile.TemporaryDirectory(prefix="wf-eval-") as tmp:
        directory = Path(tmp)
        if simulate_only:
            return simulate(directory, prefix, tools, case, model, timeout)
        adapter = AGENTS[agent]
        (directory / "fixture.json").write_text(json.dumps({
            "tools": tools, "replies": case["replies"],
        }))
        with subprocess.Popen(adapter.command(directory, model), cwd=tmp, text=True,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, start_new_session=True) as proc:
            try:
                output, err = proc.communicate(prefix + case["prompt"], timeout=timeout)
            except BaseException:
                if proc.poll() is None:
                    os.killpg(proc.pid, signal.SIGKILL)
                proc.communicate()
                raise
        if "MCP server blocked by enterprise policy: warpforge" in err:
            raise RuntimeError("Claude policy blocked the mock MCP server. "
                               "Use --simulate for a separate text-only decision test.")
        if proc.returncode:
            raise RuntimeError(f"{agent} exited with {proc.returncode}: {(err or output)[-650:]}")
        events = [json.loads(line) for line in output.splitlines() if line.strip()]
        if not (directory / "ready").exists():
            raise RuntimeError(f"{agent} did not load the mock MCP tools")
        path = directory / "calls.jsonl"
        calls = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
        return calls, adapter.parse(events, calls)

"""Export production guidance and run an isolated Codex turn against mock MCP."""
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile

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


def command(directory, model):
    # Each call gets a new directory and only the local replay server.
    config = ["--ignore-user-config", "--ignore-rules", "--skip-git-repo-check",
              "--ephemeral", "--sandbox", "read-only", "--json", "--model", model,
              "--enable", "skip_host_skill_discovery"]
    for feature in ["shell_tool", "unified_exec", "apps", "multi_agent", "plugins", "hooks"]:
        config.extend(["--disable", feature])
    settings = {
        "web_search": "disabled",
        "model_reasoning_effort": "low",
        "mcp_servers.warpforge.command": sys.executable,
        "mcp_servers.warpforge.args": ["-B", str(HERE / "mock_mcp.py"), str(directory)],
        "mcp_servers.warpforge.required": True,
        "mcp_servers.warpforge.default_tools_approval_mode": "approve",
    }
    for key, value in settings.items():
        config.extend(["-c", f"{key}={json.dumps(value)}"])
    return ["codex", "exec", *config, "-"]


def run_turn(prefix, tools, case, model, timeout):
    with tempfile.TemporaryDirectory(prefix="wf-eval-") as tmp:
        directory = Path(tmp)
        (directory / "fixture.json").write_text(json.dumps({
            "tools": tools, "replies": case["replies"],
        }))
        with subprocess.Popen(command(directory, model), cwd=tmp, text=True,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, start_new_session=True) as proc:
            try:
                output, err = proc.communicate(prefix + case["prompt"], timeout=timeout)
            except BaseException:
                if proc.poll() is None:
                    os.killpg(proc.pid, signal.SIGKILL)
                proc.communicate()
                raise
        events = [json.loads(line) for line in output.splitlines() if line.strip()]
        failures = [e.get("error", {}).get("message") for e in events if e["type"] == "turn.failed"]
        completed = [e for e in events if e["type"] == "turn.completed"]
        if proc.returncode or failures or not completed:
            raise RuntimeError((next(filter(None, failures), None) or err or output)[-650:])
        if not (directory / "ready").exists():
            raise RuntimeError("Codex did not load the mock MCP tools")
        path = directory / "calls.jsonl"
        calls = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
        items = [e["item"] for e in events if e["type"] == "item.completed"]
        attempts = [item for item in items if item["type"] == "mcp_tool_call"]
        if any(item.get("server") != "warpforge" for item in attempts):
            raise RuntimeError("an unrelated MCP server was active")
        if sorted(c["name"] for c in calls) != sorted(item["tool"] for item in attempts):
            raise RuntimeError("Codex and the mock server disagree on attempted tools")
        if os.getenv("WF_EVAL_DEBUG"):
            for item in items:
                print(item["type"], item.get("tool"), item.get("status"), item.get("error"),
                      item.get("text", "")[:300], file=sys.stderr)
        unexpected = [item["type"] for item in items if item["type"] in
                      ("command_execution", "file_change", "web_search", "collab_tool_call")]
        if unexpected:
            raise RuntimeError(f"unexpected built-in calls: {unexpected}")
        if not any(item["type"] == "agent_message" and item.get("text", "").strip()
                   for item in items):
            raise RuntimeError("no final response")
        return calls, completed[-1].get("usage", {})

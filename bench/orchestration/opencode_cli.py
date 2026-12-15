"""OpenCode runs in a fresh session per scenario with only the mock MCP tools allowed."""
from collections import Counter
import json
import os
from pathlib import Path
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
DEFAULT_MODEL = "opencode-go/deepseek-v4.1-flash"


def environment(directory):
    config = {
        "mcp": {"warpforge": {
            "type": "local", "enabled": True,
            "command": [sys.executable, "-B", str(HERE / "mock_mcp.py"), str(directory)],
        }},
        "permission": {"*": "deny", "warpforge_*": "allow"},
        "share": "disabled", "snapshot": False, "autoupdate": False,
    }
    env = {k: v for k, v in os.environ.items() if not k.startswith("OPENCODE_")}
    env.update(PWD=str(directory), XDG_CONFIG_HOME=str(directory / "config"), XDG_STATE_HOME=str(directory / "state"),
               OPENCODE_CONFIG_CONTENT=json.dumps(config))
    for name in ("PROJECT_CONFIG", "EXTERNAL_SKILLS", "CLAUDE_CODE", "AUTOUPDATE", "MODELS_FETCH"):
        env["OPENCODE_DISABLE_" + name] = "1"
    return env


def command(directory, model, session=None):
    cmd = ["opencode", "run", "--pure", "--dir", str(directory), "--model", model, "--format", "json"]
    if session:
        cmd.extend(["--session", session])
    else:
        cmd.extend(["--title", directory.name])
    return cmd


def cleanup(directory):
    # Go account selection belongs to the standard OpenCode database. Only a
    # fresh session in this exact temporary working directory belongs to us.
    options = dict(cwd=directory, env=environment(directory), text=True, capture_output=True, timeout=30)
    result = subprocess.run(["opencode", "session", "list", "--pure", "--format", "json"],
                            **options)
    if result.returncode:
        raise RuntimeError(f"unable to locate eval session for {directory}")
    sessions = [s for s in json.loads(result.stdout) if s.get("title") == directory.name]
    if len(sessions) > 1:
        raise RuntimeError(f"ambiguous eval sessions for {directory}")
    for row in sessions:
        if not row.get("directory") or Path(row["directory"]).resolve() != directory.resolve():
            raise RuntimeError(f"could not confirm ownership of session for {directory}")
        sid = row.get("id", "")
        if not re.fullmatch(r"ses_[a-zA-Z0-9]+", sid):
            raise RuntimeError("invalid eval session id")
        deleted = subprocess.run(["opencode", "session", "delete", sid, "--pure"], **options)
        if deleted.returncode:
            raise RuntimeError(f"could not clean up session {sid}")


DENIED = re.compile(r"prevents you from using this specific tool call|"
                    r"rejected permission to use this specific tool call", re.I)
INVALID = re.compile(r"was called with invalid arguments|invalid input for tool", re.I)


def refusal(state):
    if state.get("status") != "error":
        return None
    error = str(state.get("error", "")).strip()
    if error.lower() == "permission denied" or DENIED.search(error):
        return "permission denied"
    if error.lower() == "invalid arguments" or INVALID.search(error):
        return "invalid arguments"
    return None


def parse(events, calls):
    sessions = set()
    logged = Counter((c["name"], json.dumps(c["arguments"], sort_keys=True)) for c in calls)
    attempted = []
    refusals = []
    rejected = []
    steps = []
    for event in events:
        kind = event.get("type")
        if kind == "error":
            # Never include raw provider errors (may contain account data or headers).
            error = event.get("error")
            data = error.get("data") if isinstance(error, dict) else None
            code = data.get("statusCode") if isinstance(data, dict) else None
            raise RuntimeError(f"OpenCode provider error (HTTP {code if isinstance(code, int) else 'unknown'})")
        if event.get("sessionID"):
            sessions.add(event["sessionID"])
        part = event.get("part", {})
        if kind == "tool_use":
            tool = part["tool"]
            state = part["state"]
            name = tool.removeprefix("warpforge_")
            entry = (name, json.dumps(state.get("input", {}), sort_keys=True))
            reason = refusal(state)
            if reason:
                refusals.append((tool, state, entry, reason))
            else:
                if not tool.startswith("warpforge_"):
                    raise RuntimeError("unexpected tool outside Warpforge")
                attempted.append(entry)
        if kind == "step_finish":
            steps.append(part)
    if len(sessions) != 1 or not steps or steps[-1].get("reason") != "stop":
        raise RuntimeError("OpenCode did not finish in one session")
    if not any(e.get("type") == "text" and e.get("part", {}).get("text", "").strip() for e in events):
        raise RuntimeError("no final response")
    attempted_counts = Counter(attempted)
    if any(count > logged[entry] for entry, count in attempted_counts.items()):
        raise RuntimeError("OpenCode and the mock server disagree on attempted tools")
    remaining = logged - attempted_counts
    for tool, state, entry, reason in refusals:
        # A server-recorded call with a refusal-like error is an ordinary attempt.
        if remaining[entry] > 0:
            remaining[entry] -= 1
            if not tool.startswith("warpforge_"):
                raise RuntimeError("unexpected tool outside Warpforge")
            continue
        # Only an explicit client-side refusal explains a call the mock never received.
        rejected.append(dict(name=entry[0], arguments=state.get("input", {}),
                             errors=[f"{entry[0]} attempt refused by OpenCode: {reason}"]))
    if any(remaining.values()):
        raise RuntimeError("OpenCode and the mock server disagree on attempted tools")
    # These diagnostic entries never reached MCP and always fail the scenario.
    calls.extend(rejected)
    return {"session": sessions.pop(), "steps": [s.get("tokens") for s in steps],
            "cost": sum(s.get("cost") or 0 for s in steps)}

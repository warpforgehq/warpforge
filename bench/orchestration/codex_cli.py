"""Isolated Codex CLI command and trace checks."""
import json
import os
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent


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


def parse(events, calls):
    failures = [e.get("error", {}).get("message") for e in events if e["type"] == "turn.failed"]
    completed = [e for e in events if e["type"] == "turn.completed"]
    if failures or not completed:
        raise RuntimeError((next(filter(None, failures), None) or "Codex did not complete its turn")[-650:])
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
    return completed[-1].get("usage", {})

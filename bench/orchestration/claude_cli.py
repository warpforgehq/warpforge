"""Isolated Claude Code CLI command and trace checks."""
import json
import os
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
PREFIX = "mcp__warpforge__"
# ToolSearch loads deferred MCP schemas; the resource helpers reach only configured servers.
LISTED = {"ToolSearch", "ListMcpResourcesTool", "ReadMcpResourceTool"}
CALLABLE = {"ToolSearch"}


def command(directory: Path, model: str) -> list[str]:
    """The `claude -p` invocation for one turn; the prompt is written to stdin.

    @param directory per-turn directory holding fixture.json for the mock server
    @param model model alias or id for --model
    @returns the argument vector
    """
    server = {"type": "stdio", "command": sys.executable,
              "args": ["-B", str(HERE / "mock_mcp.py"), str(directory)]}
    # No --bare: it reads only ANTHROPIC_API_KEY, so an OAuth login would stop working.
    return ["claude", "-p", "--output-format", "stream-json", "--verbose",
            "--no-session-persistence", "--effort", "low", "--model", model,
            "--tools", "", "--strict-mcp-config",
            "--mcp-config", json.dumps({"mcpServers": {"warpforge": server}}),
            "--allowedTools", "mcp__warpforge", "--permission-mode", "dontAsk",
            "--setting-sources", "", "--settings", json.dumps({"disableAllHooks": True}),
            "--disable-slash-commands"]


def parse(events: list[dict], calls: list[dict]) -> dict:
    """Check one turn's stream-json events against the mock server's trace.

    @param events decoded stream-json events, in order
    @param calls calls the mock server recorded, each with "name" and "arguments"
    @returns token counts, total_cost_usd and num_turns of the turn, plus "model" when known
    @raises RuntimeError when the turn failed, left the mock tool surface or disagrees with the trace
    """
    try:
        return _parse(events, calls)
    except (AttributeError, KeyError, TypeError) as error:
        raise RuntimeError(f"unexpected Claude event shape: {error!r}") from error


def _parse(events, calls):
    if os.getenv("WF_EVAL_DEBUG"):
        _debug(events)
    for event in events:
        if event.get("type") == "assistant" and event.get("error"):
            raise RuntimeError(f"Claude API error ({event['error']}): {_text(event)}"[:650])
    results = [e for e in events if e.get("type") == "result"]
    if not results:
        raise RuntimeError("Claude ended without a result")
    result = results[-1]
    if result.get("subtype") != "success" or result.get("is_error"):
        detail = result.get("result") or "; ".join(map(str, result.get("errors") or []))
        raise RuntimeError(f"Claude turn failed ({result.get('subtype')}): {detail}"[:650])

    init = next((e for e in events if e.get("type") == "system" and e.get("subtype") == "init"), None)
    if init is None:
        raise RuntimeError("Claude did not report its tools and MCP servers")
    servers = {s["name"]: s.get("status") for s in init.get("mcp_servers", [])}
    if servers.get("warpforge") != "connected":
        raise RuntimeError(f"warpforge MCP server is {servers.get('warpforge', 'missing')}")
    if set(servers) != {"warpforge"}:
        raise RuntimeError(f"other MCP servers are active: {sorted(set(servers) - {'warpforge'})}")
    offered = [t for t in init.get("tools", []) if not t.startswith(PREFIX) and t not in LISTED]
    if offered:
        raise RuntimeError(f"Claude offered tools outside the mock server: {offered}")
    denials = result.get("permission_denials") or []
    if denials:
        raise RuntimeError(f"permission denied: {[d.get('tool_name') for d in denials]}")

    seen, attempts, unauthorized = set(), [], []
    for event in events:
        if event.get("type") != "assistant":
            continue
        for block in event["message"]["content"]:
            kind = block.get("type", "")
            if not kind.endswith("tool_use") or block["id"] in seen:
                continue
            seen.add(block["id"])
            name = block.get("name", "")
            if kind == "tool_use" and name.startswith(PREFIX):
                attempts.append({"name": name[len(PREFIX):], "arguments": block.get("input", {})})
            elif kind != "tool_use" or name not in CALLABLE:
                unauthorized.append(name or kind)
    if unauthorized:
        raise RuntimeError(f"unauthorized tool calls: {unauthorized}")
    claude, server = sorted(map(_key, attempts)), sorted(map(_key, calls))
    if claude != server:
        raise RuntimeError(
            f"Claude and the mock server disagree on attempted tools: claude={claude} server={server}"[:650])
    if not str(result.get("result") or "").strip():
        raise RuntimeError("no final response")

    usage = {k: v for k, v in (result.get("usage") or {}).items()
             if isinstance(v, (int, float)) and not isinstance(v, bool)}
    for key in ("total_cost_usd", "num_turns"):
        if key in result:
            usage[key] = result[key]
    models = [e["message"].get("model") for e in events if e.get("type") == "assistant"]
    model = next((m for m in reversed(models) if m and m != "<synthetic>"), init.get("model"))
    if model:
        usage["model"] = model
    return usage


def _key(call):
    return call["name"], json.dumps(call.get("arguments", {}), sort_keys=True, ensure_ascii=False)


def _text(event):
    content = event.get("message", {}).get("content") or []
    return " ".join(b.get("text", "") for b in content if isinstance(b, dict)).strip()


def _debug(events):
    for event in events:
        message = event.get("message")
        content = message.get("content") if isinstance(message, dict) else None
        for block in content if isinstance(content, list) else []:
            if isinstance(block, dict):
                print(event.get("type"), block.get("type"), block.get("name", ""),
                      str(block.get("text") or block.get("input") or block.get("content") or "")[:300],
                      file=sys.stderr)
        if event.get("type") == "result":
            print("result", event.get("subtype"), event.get("is_error"),
                  str(event.get("result"))[:300], file=sys.stderr)

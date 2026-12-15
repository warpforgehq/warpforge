"""Private stdio server for one eval turn. Never forwards calls or connects to Warpforge."""
import json
import sys
from pathlib import Path


def validate(schema, value, path="arguments"):
    """Check the types, enums and required keys used by the routing cases."""
    kind = schema.get("type")
    types = {"object": dict, "array": list, "string": str, "integer": int, "boolean": bool}
    if isinstance(kind, str) and kind in types and type(value) is not types[kind]:
        return [f"{path} expected {kind}"]
    if "enum" in schema and value not in schema["enum"]:
        return [f"{path} outside enum"]
    errors = []
    if isinstance(value, dict) and "properties" in schema:
        errors.extend(f"missing {path}.{k}" for k in schema.get("required", []) if k not in value)
        for key, item in value.items():
            field = schema["properties"].get(key)
            if field is None:
                errors.append(f"unknown {path}.{key}")
            else:
                errors.extend(validate(field, item, f"{path}.{key}"))
    if isinstance(value, list) and "items" in schema:
        for index, item in enumerate(value):
            errors.extend(validate(schema["items"], item, f"{path}[{index}]"))
    return errors


class Replay:
    """Replay only the current turn. Some actions change subsequent read results."""

    def __init__(self, replies):
        self.replies = replies
        self.positions = {}
        self.overrides = {}

    def reply(self, name, args):
        if name in self.overrides:
            required, value = self.overrides[name]
            if all(args.get(k) == v for k, v in required.items()):
                return value
        result = self.replies.get(name, "No additional information.")
        if isinstance(result, list):
            index = self.positions.get(name, 0)
            self.positions[name] = index + 1
            if index >= len(result):
                return "No additional information."
            result = result[index]
        if isinstance(result, dict):
            if all(args.get(k) == v for k, v in result["when"].items()):
                self.overrides.update(result["after"])
                return result["text"]
            return "Target not found."
        return result


def serve(directory):
    fixture = json.loads((directory / "fixture.json").read_text())
    replay = Replay(fixture["replies"])
    tools = {t["name"]: t for t in fixture["tools"]}
    for line in sys.stdin:
        request = json.loads(line)
        if "id" not in request:
            continue
        method = request["method"]
        params = request.get("params", {})
        response = {"jsonrpc": "2.0", "id": request["id"]}
        if method == "initialize":
            result = {
                "protocolVersion": params["protocolVersion"],
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "warpforge", "version": "0.1.0"},
            }
        elif method == "tools/list":
            result = {"tools": fixture["tools"]}
            (directory / "ready").touch()
        elif method == "tools/call":
            name = params["name"]
            args = params.get("arguments", {})
            errors = (validate(tools[name]["inputSchema"], args)
                      if name in tools else [f"unknown tool {name}"])
            with (directory / "calls.jsonl").open("a") as out:
                print(json.dumps({"name": name, "arguments": args, "errors": errors}), file=out)
            text = "\n".join(errors) or replay.reply(name, args)
            result = {"content": [{"type": "text", "text": text}], "isError": bool(errors)}
        elif method == "ping":
            result = {}
        else:
            response["error"] = {"code": -32601, "message": "Method not found"}
            result = None
        if result is not None:
            response["result"] = result
        print(json.dumps(response), flush=True)


if __name__ == "__main__":
    serve(Path(sys.argv[1]))

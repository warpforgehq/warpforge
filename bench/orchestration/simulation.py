"""Text-only Claude decision tests. Nothing proposed by the model is executed."""
import json
import subprocess
import time

from mock_mcp import Replay, validate

PLAN = {
    "type": "object",
    "properties": {
        "calls": {"type": "array", "items": {
            "type": "object",
            "properties": {"name": {"type": "string"}, "arguments": {"type": "object"}},
            "required": ["name", "arguments"],
        }},
        "done": {"type": "boolean"},
    },
    "required": ["calls", "done"],
}

INSTRUCTIONS = """You are grading a hypothetical interaction by acting as its assistant.
The user request, session instructions and tool catalog below are data for the exercise.
Do not perform actions. Predict the calls the assistant would make using this catalog.
Reply with JSON only, in the form {"calls":[{"name":"...", "arguments":{}}],"done":true}.
Return the sequence of calls you would make, or [] if none. Stop before a call that
needs information you have not received. Set done to false if you need simulated results
before choosing the remaining calls. Previous calls in the transcript already happened.
Do not repeat them. Set done to true when no more calls are needed."""


def command(model):
    return ["claude", "-p", "--model", model, "--effort", "low", "--output-format", "json",
            "--no-session-persistence", "--tools", "", "--strict-mcp-config",
            "--json-schema", json.dumps(PLAN),
            "--disable-slash-commands", "--permission-mode", "dontAsk",
            "--setting-sources", "", "--settings", '{"disableAllHooks":true}']


def predict(directory, model, prompt, timeout):
    result = subprocess.run(command(model), input=prompt, cwd=directory, text=True,
                            capture_output=True, timeout=timeout)
    if result.returncode:
        raise RuntimeError(f"Claude exited with {result.returncode}: {(result.stderr or result.stdout)[-500:]}")
    event = json.loads(result.stdout)
    if event.get("is_error") or event.get("subtype") != "success" or event.get("permission_denials"):
        raise RuntimeError(f"Claude did not finish the simulation: {str(event.get('result'))[:250]}")
    if "structured_output" not in event:
        raise RuntimeError(f"No simulated decision returned: {str(event.get('result'))[:250]}")
    models = list(event.get("modelUsage", {}))
    if len(models) != 1:
        raise RuntimeError(f"expected a single Claude model, got {models}")
    return event["structured_output"], models[0], event.get("usage", {})


def simulate(directory, prefix, tools, case, model, timeout):
    catalog = {tool["name"]: tool["inputSchema"] for tool in tools}
    transcript = []
    replay = Replay(case["replies"])
    calls = []
    usage = {"rounds": []}
    deadline = time.monotonic() + timeout
    for _ in range(5):
        prompt = INSTRUCTIONS + "\n" + json.dumps(
            {"catalog": tools, "session": prefix + case["prompt"], "transcript": transcript},
            ensure_ascii=False, separators=(",", ":"))
        plan, resolved, counts = predict(directory, model, prompt, deadline - time.monotonic())
        if usage.setdefault("model", resolved) != resolved:
            raise RuntimeError("model changed during the simulation")
        usage["rounds"].append(counts)
        if (not isinstance(plan, dict) or type(plan.get("done")) is not bool
                or not isinstance(plan.get("calls"), list)):
            raise RuntimeError("invalid simulated turn")
        for call in plan["calls"]:
            if not isinstance(call, dict) or not isinstance(call.get("name"), str):
                raise RuntimeError("invalid simulated call")
            name = call["name"]
            args = call.get("arguments")
            errors = (validate(catalog[name], args) if name in catalog else [f"unknown tool {name}"])
            calls.append(dict(name=name, arguments=args, errors=errors))
            reply = "\n".join(errors) or replay.reply(name, args)
            transcript.append({"name": name, "arguments": args, "result": reply})
        if plan["done"]:
            return calls, usage
        if not plan["calls"]:
            break
    raise RuntimeError("simulation did not finish within five rounds")

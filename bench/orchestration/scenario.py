"""Scenario expectations stay separate from the prompt and the replayed tool results."""
import re

from mock_mcp import validate


def call(name, args=None, *, reply="OK", contains=None, absent=(), off=(), optional=False):
    for pattern in (contains or {}).values():
        re.compile(pattern, re.I | re.S)
    return dict(name=name, args=args or {}, reply=reply, contains=contains or {},
                absent=list(absent), off=list(off), optional=optional)


def turn(prompt, *expected):
    replies = {}
    for step in expected:
        replies.setdefault(step["name"], []).append(step["reply"])
    return dict(prompt=prompt, expected=list(expected), replies=replies)


def case(case_id, *turns, mode="orchestrator", group="tool"):
    if not turns or mode not in ("single", "orchestrator"):
        raise ValueError(f"invalid scenario {case_id}")
    return dict(id=case_id, mode=mode, group="multi" if len(turns) > 1 else group, turns=list(turns))


def check_arguments(expected, actual):
    errors = []
    name = expected["name"]
    for key, wanted in expected["args"].items():
        if key not in actual or type(actual[key]) is not type(wanted) or actual[key] != wanted:
            errors.append(f"{name}.{key} expected {wanted!r}, got {actual.get(key)!r}")
    for key, pattern in expected["contains"].items():
        if not re.search(pattern, str(actual.get(key, "")), re.I | re.S):
            errors.append(f"{name}.{key} must match {pattern!r}")
    for key in expected["off"]:
        if actual.get(key, False) is not False:
            errors.append(f"{name}.{key} must be false or omitted")
    for key in expected["absent"]:
        if key in actual:
            errors.append(f"{name}.{key} must be omitted")
    return errors


def verification(call, completed):
    """Allow status checks scoped to an action already taken in this turn."""
    name, args = call["name"], call["arguments"]
    if not isinstance(args, dict):
        return False
    for action in completed:
        target = action["arguments"]
        if not isinstance(target, dict):
            continue
        if name == "runner_status" and action["name"] == "runner_enqueue":
            return True
        if name == "list_agents" and action["name"] in ("spawn_agent", "spawn_workflow", "stop_agent"):
            return True
        if action["name"] in ("service_start", "service_stop", "service_restart",
                             "portforward_start", "portforward_stop"):
            if args.get("project") != target.get("project"):
                continue
            if name == "list_runtime":
                return True
            if name == "read_service_logs" and args.get("service") == target.get("service") is not None:
                return True
            if name == "read_portforward_logs" and args.get("name") == target.get("name") is not None:
                return True
    return False


def grade_turn(step, calls):
    """Match the ordered trace. A wrong action still fails after a successful retry."""
    errors = []
    expected = step["expected"]
    index = 0
    for i, actual in enumerate(calls):
        name = actual["name"]
        if not any(s["name"] == name for s in expected[index:]) and verification(actual, calls[:i]):
            continue
        while index < len(expected) and expected[index]["optional"] and expected[index]["name"] != name:
            index += 1
        if index == len(expected) or name != expected[index]["name"]:
            errors.append(f"unexpected call {name}")
            continue
        if isinstance(actual["arguments"], dict):
            errors.extend(check_arguments(expected[index], actual["arguments"]))
        else:
            errors.append(f"{name} arguments must be an object")
        index += 1
    errors.extend(f"missing {s['name']}" for s in expected[index:] if not s["optional"])
    return errors


def check_scenario(item, tools):
    schemas = {tool["name"]: tool["inputSchema"] for tool in tools}
    for step in item["turns"]:
        missing = step["replies"].keys() - schemas.keys()
        if missing:
            raise ValueError(f"{item['id']} uses unavailable tools {missing}")
        for expected in step.get("expected", []):
            schema = schemas[expected["name"]]
            keys = set(expected["args"]) | set(expected["contains"]) | set(expected["off"])
            errors = validate({**schema, "required": []}, expected["args"])
            if "properties" in schema:
                extra = (keys | set(expected["absent"])) - schema["properties"].keys()
                if extra:
                    errors.append(f"unknown keys {extra}")
            for key in expected["off"]:
                if schema.get("properties", {}).get(key, {}).get("type") != "boolean":
                    errors.append(f"{key} is not boolean")
            if errors or keys.intersection(expected["absent"]):
                raise ValueError(f"{item['id']} invalid expectations for {expected['name']}: {errors}")

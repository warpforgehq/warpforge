# Orchestration evals

Measure which Warpforge tools a model actually calls, including arguments, targets,
order and unwanted side effects. These cases cover delegation, workflow decisions,
Factory delivery, backlog notes, service logs and a question that needs no tools.
They do not grade prose, code quality, the desktop UI or the implementation of a tool.

## Run locally

Run from the repo root with Python 3.9+ and the Rust toolchain. The offline checks
do not need a model. The second command compiles a test-only fixture exporter and
checks the chosen cases against the real project tool names.

```sh
python3 -B -m unittest discover -s bench/orchestration
python3 bench/orchestration/run.py --against 84d68070
```

For a live comparison, sign in to Codex CLI or Claude Code. Each turn uses the
selected account's quota. Each command below runs one pair of fresh sessions.

```sh
python3 bench/orchestration/run.py --live --model gpt-6-luna \
  --against 84d68070 --case workflow_factory_pr
python3 bench/orchestration/run.py --live --agent claude --model opus \
  --against 84d68070 --case workflow_factory_pr
```

The default agent is Codex. Its default model is `gpt-6-luna`. Selecting
`--agent claude` defaults to `opus`. To check both directions of PR delivery
three times per prompt, run the following 12 turns.

```sh
python3 bench/orchestration/run.py --live --agent claude --against 84d68070 \
  --case workflow_factory_pr --case workflow_child_no_pr --samples 3 --jobs 2
```

Omit `--case` for the whole suite, or repeat it to select several cases. Omit
`--against` to run only the working copy. To compare a prompt edit against the
version you started from, pass `--against HEAD` before committing it. For ten
cases, two variants and three samples, budget 60 turns. Two jobs can overlap.

```sh
python3 bench/orchestration/run.py --live --model gpt-6-luna \
  --against HEAD --samples 3 --jobs 2 --out "${TMPDIR:-/tmp}/wf-eval.jsonl"
```

The optional output path must be new. Each line contains a case, sample, variant,
agent, model, CLI version, transport, prompt and tool fingerprints, usage, elapsed
time, calls and grading errors. Claude reports its resolved model under `usage.model`.
Keep raw traces private and outside the checkout. For MCP runs, set
`WF_EVAL_DEBUG=1` for short response previews on stderr.

## Test decisions when Claude cannot connect to MCP

If Claude Code policy blocks the local replay server, the MCP run reports an
infrastructure error. To measure which calls Claude proposes in text, explicitly
select simulation. This still sends requests to Claude and uses model quota.

```sh
python3 bench/orchestration/run.py --agent claude --model claude-opus-5-5 \
  --simulate --live --against 84d68070 --jobs 2
```

In this mode Claude receives the catalog as JSON and returns a structured list
of proposed calls. When it needs a result to continue, the next request includes
the preceding calls and their fixture replies, up to five requests per turn.
No MCP server is connected. The same grader checks names, arguments and order.
Keep `transport=simulation` results separate from `transport=mcp`. Simulation
cannot test tool discovery, permissions or actual tool execution.

## What changes between the two runs

The baseline reads only ORCHESTRATOR_SYSTEM and RUNTIME_MCP_SYSTEM from the Git
revision. The runner verifies its string reader against the compiled working copy.
Both arms use the current MCP definitions, the same synthetic roster, shared
visual guidance and the same user request. Project memory, live runtime context,
personal roles and project files are omitted. Each sample alternates which
variant runs first. This isolates those two prompt blocks even when the same
commit also edits tool descriptions. It does not compare two installed builds.

In MCP mode both CLIs run with low effort in an empty temporary directory. Codex disables
user config, shell, apps, hooks and native delegation. Claude uses print mode,
disables built-in tools and skills, and loads only the mock MCP configuration.
The Warpforge MCP server only replays local fixtures. There is no connection to the Warpforge
daemon. The server records calls before replying and checks basic schema types,
required fields and enums. Replies are scripted per tool and case, with no live
state transitions. A failed attempt still counts if the agent later repairs it.

## Read the results

A regression is a passing baseline and a failing candidate in one pair. Repeat
the affected case and inspect the arguments before drawing conclusions. A single
failure can be model variation. Check sample counts per case and keep model and
CLI version fixed. Exit 0 means the candidate passed, 1 means a candidate failure
and 2 indicates a run error. Infrastructure errors are excluded from pass rates.
A batch made up entirely of run errors stops the run.

To add a case, give it a synthetic request and replies in `cases.py`, define the
allowed actions and checks, then add a passing trace and a realistic near miss
to `test_cases.py`. Keep IDs discoverable from the prompt or a preceding reply.

## First comparison, 2026-12-14

Codex CLI 0.165.0, gpt-6-luna, low effort. The two prompt blocks came from
84d68070 and 3d620724. Both arms used the tool descriptions from 3d620724.

| Scope | Earlier | Shortened |
| --- | ---: | ---: |
| Ten cases, one sample each | 10/10 | 9/10 |
| Two additional draft PR samples | 2/2 | 2/2 |

In the first draft PR sample the shortened prompt produced the correct goal text
but sent `pull_request=false` to `spawn_workflow`. That would start a child
workflow without Factory delivery. The earlier prompt passed all three draft PR
samples. The shortened prompt passed two. Other cases only ran once per variant.

## Claude text simulation, 2026-12-14

Claude Code 2.1.341, claude-opus-5-5, low effort. The two prompt blocks and tool
definitions matched the first comparison. Team policy blocked the test MCP server.
The results here use structured text decisions only.

| Scope | Earlier | Shortened |
| --- | ---: | ---: |
| Ten cases, one sample each | 9/10 | 10/10 |
| Two additional samples asking for a draft PR | 2/2 | 2/2 |
| Two additional samples explicitly declining a PR | 2/2 | 2/2 |
| Two additional log cursor samples | 2/2 | 2/2 |

Claude proposed the correct explicit boolean in all 12 PR decisions. On the first
log case the earlier prompt yielded `after=1841`, skipping the inclusive cursor
1840. Both repeats used 1840. The sample is too small to establish a difference
in reliability. These counts exclude setup probes and an incomplete pilot that
used free-form output before the structured schema was added.

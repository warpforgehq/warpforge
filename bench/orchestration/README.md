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

For a live comparison, sign in to Codex CLI. Each turn uses the selected account's
quota. Start with one pair. This command uses two fresh sessions.

```sh
python3 bench/orchestration/run.py --live --model gpt-6-luna \
  --against 84d68070 --case workflow_factory_pr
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
model and CLI version, prompt and tool fingerprints, usage, elapsed time, attempted
calls and grading errors. Keep raw traces private and outside the checkout.
Set `WF_EVAL_DEBUG=1` for short response previews on stderr.

## What changes between the two runs

The baseline reads only ORCHESTRATOR_SYSTEM and RUNTIME_MCP_SYSTEM from the Git
revision. The runner verifies its string reader against the compiled working copy.
Both arms use the current MCP definitions, the same synthetic roster, shared
visual guidance and the same user request. Project memory, live runtime context,
personal roles and project files are omitted. Each sample alternates which
variant runs first. This isolates those two prompt blocks even when the same
commit also edits tool descriptions. It does not compare two installed builds.

Codex runs with low reasoning effort in an empty temporary directory, with
user config, shell, apps, hooks and native delegation disabled. Its Warpforge MCP
server only replays local fixtures. There is no connection to the Warpforge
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

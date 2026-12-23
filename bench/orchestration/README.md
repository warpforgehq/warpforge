# Orchestration evals

Measure how an agent chooses Warpforge tools, arguments, targets and call order.
The suite has 105 scenarios (127 user turns). It checks all 58 current project
tools, excluding the deprecated `create_task` alias. This is coverage of the
**expected calls**. The model can miss tools, and the mock never executes their
implementations. The checks do not grade prose, code quality or the desktop UI.

## Run locally

Run from the repo root with Python 3.9+ and the Rust toolchain. These offline
commands need no account. The runner compiles a test-only fixture exporter,
validates the scenarios against each mode's actual tool definitions and fails
if a new tool lacks a dedicated case.

```sh
python3 -B -m unittest discover -s bench/orchestration
python3 bench/orchestration/run.py --agent opencode --list
python3 bench/orchestration/run.py --agent opencode --against 84d68070
```

Sign in to the chosen CLI first. Only `--live` starts model requests. Each request
uses that account's quota. For a small DeepSeek Flash check, try both directions
of the pull request decision.

```sh
python3 bench/orchestration/run.py --agent opencode --live \
  --case workflow_factory_pr --case workflow_child_no_pr
```

Choose `--agent opencode` for `opencode-go/deepseek-v4.1-flash`, `--agent claude`
for `opus`, or `--agent codex` (the default) for `gpt-6-luna`. Use `--model` to
override the model ID. OpenCode takes a full `provider/model` ID.

| Selection | Scenarios | What it exercises |
| --- | ---: | --- |
| `--group core` | 10 | Original delegation, workflow, Factory, log and backlog checks (default) |
| `--group tool` | 47 | Specific tool choices, arguments and targets |
| `--group decision` | 26 | Whether to act, which action to take and when to stop |
| `--group multi` | 22 | A second user message changes or clarifies the request |
| `--group all` | 105 | Full suite (127 turns) |

Repeat `--case` to select individual scenarios. With no selection, offline and
live runs use the 10 core scenarios (**10 turns per sample per prompt**). Use
`--group all` to run **all 127 turns per sample per prompt**, and `--list`
with no selection to show all cases. Omit `--against` to run only the working
copy. To compare a prompt edit against its starting point, pass `--against HEAD`
before committing. For example, the following commands run a single full suite
and a paired comparison of the ten core cases (60 turns).

```sh
python3 bench/orchestration/run.py --agent opencode --live --group all --jobs 3 --timeout 150 \
  --out "${TMPDIR:-/tmp}/wf-flash.jsonl"
python3 bench/orchestration/run.py --agent codex --live --group core \
  --against HEAD --samples 3 --jobs 2 --out "${TMPDIR:-/tmp}/wf-core.jsonl"
```

The optional output path must be new. Each line contains a scenario, sample,
variant, agent, model, CLI version, transport, prompt and tool fingerprints,
usage, elapsed time, calls with turn numbers and grading errors. Multi-turn usage
appears in `usage.turns`. OpenCode reports estimated costs for completed scenarios.
Keep traces private and outside the checkout. Codex and Claude MCP runs support
`WF_EVAL_DEBUG=1` for short response previews on stderr.

## Test decisions when Claude cannot connect to MCP

If Claude Code policy blocks the local replay server, the MCP run reports an
infrastructure error. To measure which calls Claude proposes in text, explicitly
select simulation. This still sends requests to Claude and uses model quota.

```sh
python3 bench/orchestration/run.py --agent claude --model claude-opus-5-5 \
  --simulate --live --group core --against 84d68070 --jobs 2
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

In MCP mode each scenario starts in an empty temporary directory. Codex and
Claude use low effort. Codex disables user config, shell, apps, hooks and native delegation. Claude uses print mode,
disables built-in tools and skills, and loads only the mock MCP configuration.
OpenCode uses its normal account and default effort with a fresh session,
`--pure`, an isolated configuration and permissions limited to `warpforge_*`.
It continues the same session for follow-ups. After the scenario the runner
deletes only sessions matching the temporary directory and its unique title.
An interrupted process may leave a session named `wf-eval-*` in OpenCode.
Codex and Claude use ephemeral calls. Follow-ups include a replay of earlier
user messages, recorded calls, observed replies and the preceding final answer
(when available). They never receive later prompts or the expected trace.

The Warpforge MCP server only replays local fixtures. There is no connection to the Warpforge
daemon. The server records calls before replying and checks basic schema types,
required fields and enums. Replies are scripted per tool in call order within
each turn. Service and port-forward actions update the mock status and logs for
subsequent reads in that turn. A failed attempt still counts if the agent later repairs it.

## Read the results

A regression is a passing baseline and a failing candidate in one pair. Repeat
the affected case and inspect the arguments before drawing conclusions. A single
failure can be model variation. Check sample counts per case and keep model and
CLI version fixed. Exit 0 means the candidate passed, 1 means a candidate failure
and 2 indicates a run error. Infrastructure errors are excluded from pass rates.
A batch made up entirely of run errors stops the run.

The 90 added scenarios check an ordered trace, including explicit optional
reads and scoped status checks after an action. Other unrequested calls fail
the scenario. The `extra_reads_only` diagnostic marks failures that would pass
by dropping only unrequested lookups. A schema error, a wrong target or draining
the inbox cannot be excused this way. The original cases retain their custom
grading rules. A passing scenario on one model cannot certify another model.

To add a scenario, use `case`, `turn` and `call` in `coordination.py`, `projects.py`
or `context_tools.py`. Use `args` for exact fields, `contains` for regex checks,
`absent` for omitted keys and `off` for false or omitted flags. Give the agent
a way to learn every ID from the prompt or a preceding reply. Add a passing
trace and a near miss to the offline tests and update the inventory counts.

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

## OpenCode smoke run, 2026-12-14 to 2026-12-15

OpenCode 1.19.6 with `opencode-go/deepseek-v4.1-flash` used the current
prompt and mock MCP. The initial 61 cases and remaining 39 cases together
exercised all 57 supported tools. Scoring the first trace for each case gave
38 passes, 33 failures attributable solely to extra lookups, 28 other failures
and one timeout on the latency chart. OpenCode estimated $0.289 for completed
cases, excluding probes and repeats. This was an exploratory run. Runtime
fixtures changed after the first 61 cases to show updated state following
a service or port-forward action. Five separate runtime rechecks yielded
three passes. Use a fresh paired run for a prompt comparison.

On ten shared cases, DeepSeek passed three and Codex Luna passed seven.
For the ambiguous automation deletion, DeepSeek waited for clarification
but made additional reads. Codex attempted both deletions immediately.

In a separate paired test of draft PR and child workflow requests, both
84d68070 and the current prompt got the PR decision right on four out of
four attempts each. Both scored three out of four on the full trace.
A setup probe also showed that Flash can omit the flag on a draft PR request.
Keep checking this choice on each model.

## Full Claude simulation, 2026-12-15

Claude Code 2.1.341, claude-opus-5-5, low effort, current prompt at 5412fee3.
The team policy still blocked the mock MCP server. This run used structured
text proposals for all 100 scenarios (121 user turns), one sample each.
The model proposed 56 distinct tools in completed first attempts.

| Selection | Passed | Extra reads only | Other failures | Incomplete |
| --- | ---: | ---: | ---: | ---: |
| Core | 10 | 0 | 0 | 0 |
| Tool | 43 | 2 | 0 | 1 |
| Decision | 21 | 2 | 0 | 0 |
| Multi | 17 | 2 | 2 | 0 |
| Total | 91 | 6 | 2 | 1 |

The worker start case exhausted five simulation rounds. Its separate retry
passed and proposed the remaining tool, `service_start`. The two multi-turn
failures were a proposed API restart before clarification and repeated log
reads beyond the expected trace. The extra-reads diagnostic keeps calls to
tools named in the fixture, so it can miss repeated reads.

All seven scenarios using `spawn_workflow` or `runner_enqueue` passed. For
the two explicit, opposite requests in the core group, Claude proposed
`pull_request=true` for the draft PR and `false` for the child workflow.
These results do not test how Claude discovers tools or executes MCP calls.

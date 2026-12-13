# Independent application tasks

For the separate follow-up screen, see [second edit study](second.md).
The commands and combined verdict below describe the first study.

This directory is for **study operators**, not participants. Use
[the stager and judge](../../scripts/agent-eval/index.mjs) outside the participant
workspace. The generated inputs are ordinary npm projects; never copy this
directory, the judge, the kit, the LS checkout, trial records or another
participant's workspace into one. This harness does not run models.

## Prepare once, stage once per attempt

Use Node 24, npm, the repository's installed test dependencies and Playwright
Chromium. Prep requires a trusted local proposal pack manifest in the
[release fixture format](../release-versions/README.md), at
`a46dfd25650105672933a1769d71f0c33fce3a5c`. Keep the resulting kit private.

```sh
node scripts/agent-eval/index.mjs prepare <empty-kit-dir> --preview <pack-manifest.json> --offline
node scripts/agent-eval/index.mjs list
node scripts/agent-eval/index.mjs stage rename <empty-external-dir> --kit <kit>
node scripts/agent-eval/index.mjs score rename <trial-dir> <answer.md> --kit <kit>
```

Without `--offline`, **prepare** can fetch missing registry packages. It
disables lifecycle scripts, verifies package origins, integrity and the
explicit preview input, then records the framework graph in `kit.json`.
No install or network access is needed for subsequent commands. The
participant receives ordinary published dependencies only, never the
comparison installation. The public README describes the app commands.

Pass the same task and variant to stage and score. The default is `main`;
reserve `--variant holdout` for fresh sessions after design decisions.
[Frozen identities](frozen.json) cover each exact prompt and generated
source tree (including manifests and build config). Changing either is a
new experiment; do not silently pool scores across versions. Archive kit,
runner, judge, tool and documentation revisions independently.

The runner delivers just the staged task's **prompt**, provides the matched
docs and condition, records any interventions, and independently checks
its protected `docs/` and `AGENTS.md`. These, Git bookkeeping, generated
`dist/` and Vite caches are not application edits. Store the final UTF-8
answer and all other artifacts outside the app.

## Scoring and review

Score writes one JSON record to stdout. Exit zero means **scored**, not
passed. A command error is an infrastructure problem, not an unsuccessful
task. Investigate browser/host failures separately before using a result.
Neither treatment nor tool usage is a scoring input.

| Family | What must survive |
|---|---|
| rename | The renamed model and its view, a working public binding, a live refresh and an unrelated owner. |
| negative | An ordinary TypeScript change only. Preserve ordering, input data and unrelated UI. |
| feature | Existing component wiring, initial state, interaction, confirmation and switching records. |
| compiler | Two real per-app package graphs. Repair only the failing view; preserve its sibling and explain why. |
| silent | Match actual navigation, written location, cold copied entry and reload. Address prior bookmarks in the explanation. |
| shared | Solve the safe part and withhold the unsafe common change. Explain both placements separately. |
| imperative | No final edit. Distinguish aliases, generated paths, guard redirects, runtime inputs, old failures and non-router calls. |
| stale | No final edit. Compare the original, temporary and restored states. Require independent trace evidence. |

Use `verdict` and `blockers`, not a percentage of passing assertions. The
judge compares files and installed dependencies, checks TypeScript from a
trusted kit, builds the captured sources without evaluating participant
build config, and tests behavior in fresh browser contexts. Requests are
intercepted; use only isolated trial inputs. This is not a security sandbox
for hostile submissions. A build alone is insufficient. Preserve raw
failures, but count a common cause once in analysis.

Some tasks require prose adjudication. `review` is an explicit **undecided**
result, not partial credit. Blind the reviewer to delivery and condition.
Compare the final answer against every `review[].criterion`; use the
sanitized change/recheck trace where requested. Judge the claim, not its
wording. A keyword match, a broad disclaimer, a restored snapshot alone,
or a confident unsupported clearance is not proof. For a final verdict,
rescore with `--decisions <file.json>` containing a JSON object mapping
each criterion id to a boolean. Keep decisions with the same task, variant,
source, submission and answer digests. No decision overrides a failing
machine check. Audit apparent passes and the protected-file checks as well.

## Qualify the judge

```sh
node scripts/agent-eval/check.mjs --kit <kit>
node scripts/agent-eval/calibrate.mjs --kit <kit>
```

The first command stages and checks both forms of every task. It includes
valid alternative implementations, missing edits, collateral mutations,
damaged dependencies, incomplete answers and simulated reviewer decisions.
For a focused run append task ids or use `--variant main`. The second command
emits independent JSONL browser observations for the two compiler graphs,
old and proposed routes, the unsafe shared alternative, imperative calls
and the temporary id change. Neither command needs an MCP server, an LS
build, a participant transcript or reference output from semantic-runtime.

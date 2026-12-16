# Comparing Aurelia tooling in real coding sessions

This optional operator harness launches a **local Codex CLI** against fresh,
disposable apps from [the independent judge](../../fixtures/agent-eval/README.md).
It isn't a test dependency, a new MCP tool or a service. Nothing here is
part of the application being evaluated. Use only material fit for submission
to the selected agent. Never give the agent this checkout, the kit, the
judge, outcomes, neighboring sessions or study records.

The [second study](screen.md) has a fixed six-condition edit screen.
Its preview does not invoke a client, stage a case or call a model. The
custom plans below remain available for reproducing the first study.
Use its historical installation for reproduction: the harness launches
`au-mcp.js` without flags, which now selects the task surface rather than
the expert surface.

## Freeze the inputs

1. Prepare and qualify a kit as described in the judge. Install the exact
   MCP build you want to test elsewhere, outside this repo and the apps.
   Verify its TypeScript peer, lockfile, bundle and docs snapshot. Keep
   the kit and server immutable until the last score. Use separate records
   directories for different models, plans or trial populations.
2. Use an authenticated, trusted Codex executable and check its version.
   The client bridge uses the login and model defaults, not user config,
   installs no plugins and does not change the default MCP configuration.
   Run a separate canary verifying actual tool access and an ordinary file
   edit. Record the observed model, effort, discovery and approval behavior
   separately: the CLI's JSON usage events don't establish them.
3. Build a private plan. This reads pinned framework Git objects without
   fetching or checking out a branch. It copies RC.2 Markdown; compiler
   trials also get RC.1, and router trials get the proposal guide and
   router pages at the judge's revision.

```sh
node scripts/agent-study/prepare.mjs <codex-executable> <kit> <installed-au-mcp.js> [framework-tree]
node scripts/agent-study/run.mjs <plan.json> a rename 1
node --test scripts/agent-study/study.test.mjs
```

The second command stages a dry run, **not** a model call. Inspect the
printed working directory. Check for leaked paths, package mismatches,
or source/guide hints that give away the answer. The records directory
contains a separate folder for every attempt. Keep the temporary apps
until scoring is complete. These are isolated by fresh directories,
filtered child environment and instructions, **not** a guarantee that
the client is unable to read the rest of the machine. Use a disposable
host when stronger isolation is needed.

## Run a paired block

A plan is local JSON with absolute paths and one entry per arm. The default
arms are ordinary tooling and matched docs (`a`), the same plus a short
`AGENTS.md` (`b`), and the same as a plus the supplied MCP server (`c`).
To compare [task MCP and CLI](../../packages/mcp/docs/task-comparison.md),
replace the arms in a new plan, retaining the same tasks, documents,
timeout and scoring. Fields:

- `server` or `cli`: absolute trusted JS entry. Set `digest` to the SHA-256
  of that exact entry; also freeze the entire installation, including
  shared `au-core-*.js` modules. The MCP client
  requires successful registration under `au-mcp`. The CLI is offered
  through a `hint` containing the executable path, e.g.
  `Run node /tools/au-query.js --help for the local analyzer.`
  Historical private CLI installs need `--tasks` before `--help`.
- `advice`: true for [the study instructions](design.mjs), or a string for
  a specific intervention. `hint`: an optional extra sentence in the
  user request. Keep directly requested use separate from natural use.
- `timeout`: per-client wall limit in milliseconds, not a model cost cap.
  Optionally add `stack` metadata and `sources[task][variant]` digests.
  The judge independently freezes the prompts and sources.

**Only add `--run-agent` to start an actual session.** This uses the
operator's account and consumes usage. The bridge was exercised with
Codex CLI 0.177.3 on Windows. It uses ephemeral runs with automatic
approval review (`--approve-for-me`), not unrestricted approvals. Local
shell operations and the agent's own external integrations are governed
by the client. The assigned request excludes network use and package
installation; npm is set offline. Generated outputs can include sensitive
code, commands or arguments. Keep all logs private.

```sh
node scripts/agent-study/run.mjs <plan.json> <arm> <task> <repetition> [main|holdout] --run-agent
```

For each task/repetition, run every assigned arm once. Use `order` in
[design.mjs](design.mjs) with the same seed to rotate the order; the
report includes the actual sequence. Keep holdouts for decisions made
**before** looking at their results. Do not retry an ordinary miss.
Retain infrastructure failures and reasons for any explicitly excluded
attempts outside the comparison rather than silently dropping them.

## Assess work, not tool use

```sh
node scripts/agent-study/assess.mjs <plan.json>
node scripts/agent-study/assess.mjs <plan.json> --recheck
node scripts/agent-study/report.mjs <plan.json> <masked.json> --blind
node scripts/agent-study/report.mjs <plan.json> <results.json> --decisions <decisions.json>
```

The runner records a generated `work-XXXXXX` workspace ID. Absolute paths in
the recorded command, input and definition describe the original invocation;
never edit them when relocating the study. For older inputs the same ID comes
from the matching recorded root and definition. Each workspace must be a real
direct child of the **current** OS temporary directory, not a link to another
trial. Move the complete workspaces without renaming them; restore any archived
dependency copies before judging. The judge still verifies the actual installed
dependencies, submission and kit.

To recheck a moved kit or records directory, point to their new locations
without changing the original plan:

```sh
node scripts/agent-study/assess.mjs <plan.json> --recheck --kit <kit> --records <records>
```

These overrides only apply to rechecks. A missing score is an error, not
permission to create one. Rechecking does not invoke an agent.

Assessments check the held-out answers and app contents, not a
participant-supplied test result. `--recheck` compares existing verdicts
rather than overwriting them. Hand the masked packet to independent
reviewers without the arm mapping. It only includes cases with a prose
rubric and masks obvious tool names; review for remaining identity clues.
Record the final decisions as `{ "ticket-uuid": { "criterion": true } }`.
The stale task's `trace` criterion is **not** for the prose reviewer:
inspect `trace.jsonl`, comparing the order of source hashes, interventions,
checks and restoration. A final unchanged file doesn't prove an intervening
trial; a watcher can also coalesce events. Do not award an unobserved action
on the strength of a claim alone. Sample mechanical passes for adverse
side effects and unsupported statements as well.

Review raw trajectories **after** judging. The runner retains completed
public commands and tool names/arguments, not command output or private
model traces. CLI command matches include help and may include combined
shell commands; inspect them before crediting useful engagement. Nonzero
shell exits can include ordinary searches without matches. Client input,
cached input, output and serialized tool bytes are different quantities.
Call logs don't reveal the exact tool list or content shown to the model.
Missing usage is not zero. Check that the intended task blocks all ran;
the reporter refuses partial blocks and mixed variants but cannot infer a
whole block that was never staged. No trial count or score alone is a
shipping decision.

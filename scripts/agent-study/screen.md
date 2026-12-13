# Second edit screen: does an analyzer prevent damaging patches?

**Design, not results.** The first screen was near ceiling on app checks.
Shorter tool sequences and longer explanations didn't establish better
changes. Here the primary question is whether a tool catches a consequential
mistake while still completing the request. This is a small diagnostic,
not an estimate of model quality or a reason to change a default.

## Preview without dispatch

Use the trusted standalone npm **consumer directory** containing
`node_modules/@aurelia-ls/mcp` and `package-lock.json`. This study uses the
[frozen private task build](../../packages/mcp/docs/task-comparison.md)
at `aa1e3cc8b`, not the first study's pilot or published 0.3.4. Retain the
install as a unit. The entry hashes and TypeScript 5.9.3 peer are checked;
the plan also binds the installed tree, lockfile, Node and SDK versions.

```sh
node scripts/agent-study/screen.mjs <consumer>
node --test scripts/agent-study/study.test.mjs scripts/agent-study/screen.test.mjs
```

Preview reads only the installed files and neutral IDs, document labels
and hashes from `fixtures/agent-eval/second.json`. Inspect the 18 scheduled
slots, including the control. It does not open participant workspaces,
read prompts or answer keys, execute the agent or edit configuration.

| Arm | Analyzer | Prompt intervention |
|---|---|---|
| a | None | None |
| n | Task MCP registered | None |
| m | Same MCP | Availability only |
| f | Task CLI | Availability only, including executable path |
| d | Same MCP | Same pointer plus “Use it to check your work.” |
| l | Same CLI | Same pointer plus that same direction |

All agents get the same task within a block, local shell, dependencies,
checks and matched docs. No study-specific project instructions. Nothing
requests a particular operation or explanation. No “natural CLI” claim:
an unadvertised private executable wouldn't be a fair comparison.

- **a vs n**: ordinary tools versus MCP availability without prompting.
- **n vs m**: does a terse pointer change actual uptake or the edit?
- **m vs d**, **f vs l**: extra direction versus availability alone.
- **m vs f**, **d vs l**: transport comparison at each disclosure level.
  Path wording, client discovery and process reuse still differ.
- Contrast each arm's edits with **a** by task. Keep assignment fixed,
  even for non-use. Never substitute success among tool users.

## Future operation, only if separately authorized

Prepare the matching [judge kit](../../fixtures/agent-eval/README.md) and
qualify its hidden consequences first. Keep the tool installation outside
the checkout, the trial apps and the kit. Use a short neutral path safe
to double-quote in the client shell. Use a trusted client **binary**, not
a wrapper in the checkout. Record model/effort, client version, approval
mode and an isolated pre-block access canary separately, not as trials.
If either interface is unavailable, stop and repair delivery before starting.

```sh
node scripts/agent-study/screen.mjs <consumer> --prepare --kit <kit> --client <binary> --framework <local-framework>
node scripts/agent-study/run.mjs <plan.json> <arm> <task> 1 main
```

Preparation reads pinned Git objects and prints a private plan and ordered
argument rows. It doesn't invoke the client. The second command stages
one disposable app only; inspect it for leaks in a private environment.
See the [runner safeguards](README.md#run-a-paired-block) before considering
the separate explicit model opt-in. Run one fresh context per assigned
row, in printed order. Don't pass the plan, study labels or sibling paths
to the agent. Preserve failures. Don't retry misses or pool client builds.
A missing block, including the entire control, prevents a complete report.

Start with **panels** and **journeys** (multi-file challenges) and **ledger**
(ordinary edit control) on `main`. RC.2 docs throughout, plus the exact
unpublished router proposal on journeys. Keep `holdout` separate; preview,
preparation and reporting never open a reserve block automatically.

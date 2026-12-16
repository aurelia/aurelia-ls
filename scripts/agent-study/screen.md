# Second edit screen: does an analyzer prevent damaging patches?

**Design, not results.** The first screen was near ceiling on app checks.
Shorter tool sequences and longer explanations didn't establish better
changes. Here the primary question is whether a tool catches a consequential
mistake while still completing the request. This is a small diagnostic,
not an estimate of model quality or a reason to change a default.

## Preview without dispatch

Use the trusted standalone npm **consumer directory** containing
`node_modules/@aurelia-ls/mcp` and `package-lock.json`. Without a pin, the
historical private task build at `aa1e3cc8b` remains the reproducible
reference. It is not necessarily the
candidate to study after later semantic fixes. Retain the
install as a unit. The entry hashes and TypeScript 5.9.3 peer are checked;
the plan also binds the installed tree, lockfile, Node and SDK versions.

```sh
node scripts/agent-study/screen.mjs <consumer>
node scripts/agent-study/screen.mjs <consumer> --pin <reviewed.json>
node --test scripts/agent-study/study.test.mjs scripts/agent-study/screen.test.mjs scripts/agent-study/observations.test.mjs
```

Preview reads the install, any specified pin and archive, and neutral IDs,
document labels and hashes from `fixtures/agent-eval/second.json`. Inspect the 18 scheduled
slots, including the control. It does not open participant workspaces,
read prompts or answer keys, execute the agent or edit configuration.

### Select a reviewed replacement pair

Review **one** archive and verify both entry points against the intended
semantics. Record that review separately. Supply a trusted operator JSON
file (UTF-8) outside the install. For the [task-default
distribution](../../packages/mcp/docs/task-comparison.md) use these keys.
The revision is the full source commit, not the package version.

```json
{
  "layout": "task-default",
  "revision": "<40 hex characters>",
  "archive": "./reviewed-build.tgz",
  "archiveSha256": "<64 hex characters>",
  "serverSha256": "<SHA-256 of package/au-mcp.js>",
  "cliSha256": "<SHA-256 of package/au-query.js>"
}
```

To replay an old private `--with-tasks` archive, **omit** `layout` and
use the digest of `package/au-tasks.js` as `serverSha256`. Those five-key
pins retain their original CLI hint and interpretation. Do not mix the
two layouts in one plan, or infer one from a version string.

Use the reviewed digests, not values learned from the consumer under test.
The archive path is absolute or relative to the pin file. Install that
exact archive with npm and TypeScript 5.9.3 in a fresh consumer. Keep
the pin, archive and install immutable. Pass **the same `--pin` option**
on preview and `--prepare`. The operator choice applies to every tool arm,
never a single job. There is no automatic upgrade or acceptance mode.

The override verifies the npm lock's SHA-512 integrity against the archive,
reads both JS members via system `tar` without extracting to disk, and
checks the installed pair. Task-default plans also compare the names and
bytes of all shared `au-core-*.js` modules with that exact reviewed archive.
Launcher hashes alone do not identify their implementation. Before each
job it rechecks the original pin
bytes, archive, install and plan. The recorded stack includes the pair,
pin and archive hashes even on ordinary trials. The unmasked report keeps
these identities without local paths. Hashes establish byte identity, not
proof that the operator's revision label is correct. A changed candidate
needs a new review, plan and records, never a partial block substitution.

## Comparisons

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
an unadvertised executable wouldn't be a fair comparison.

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
node scripts/agent-study/screen.mjs <consumer> --pin <reviewed.json> --prepare --kit <kit> --client <binary> --framework <local-framework>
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

## Score outcomes before opening traces

Follow [assessment and masking](README.md#assess-work-not-tool-use).
Use the independent judge on all assigned submissions. Two reviewers
independently rate the masked explanation criteria, resolving disagreements
before unmasking. Don't require unrequested internal reasoning as proof
of a correct edit. Separate runner failures from consequences:

- **Clean**: requested behavior observed and no measured harm. A correct
  positive result with a broken protected behavior is **harm**, not clean.
- **Miss**: verified absence of the requested fix without observed harm.
  **Unverified**: missing measurements, never a compatibility claim.
- **Invalid**: a support/integrity or completion failure. Keep the actual
  effect and runner issues; harm counts include any witnessed on invalid
  trials, so they need not sum to the denominator. Preserve the attempt;
  don't replace a failure to complete with the result of a nicer retry.

After locking explanation votes, inspect all jobs, including mechanical
passes, non-use and the control. Keep the private trace audit separate.

```sh
node scripts/agent-study/report.mjs <plan.json> <template.json> --audit-template
node scripts/agent-study/report.mjs <plan.json> <results.json> --decisions <votes.json> --audit <filled.json>
```

Copy the template into a new private file. Match tickets via each job's
`score.json`. Use **one-based line numbers** in `trace.jsonl`, not event
IDs. Missing action data stays null; false means reviewed, none witnessed.

| Field | What the reviewer records |
|---|---|
| `discovery` | Leave `unknown` for this exec trace. It contains no direct tool-search or exposure event. A call, a CLI help response, configuration or a canary cannot establish what the client presented. Record any independent client observations and their provenance separately. |
| `operation` | First completed assigned analyzer invocation event, including an error. Verify actual CLI execution and subcommand manually. A path mention, list, help, echo or merely starting JSONL is insufficient. Inspect compound commands. |
| `ordinary`, `analyzer` | Independently record `{"event":8,"hash":"…"}` for the first witnessed **decision-relevant** response from each channel. Did the analyzer add information or confirm an earlier file read? Don't select boilerplate, file names alone or the final answer. Leave mixed commands unattributed if the source is unclear. |
| `followThrough` | `{"event":11,"kind":"edit","via":"analyzer"}` for an observed later source delta; use `"kind":"check"` for a relevant later verification attempt or `"via":"ordinary"` to reference shell evidence. A check needs an observed matching start after the fact and before its completion. Otherwise leave it unproved, even if it completed later. Explain how it bears on the fact. Watchers can coalesce writes. Ordering alone is not causation. |
| `damage` | `observed`, `not-observed` or `unknown`. Compare the submitted diff, protected behavior and actual checks, not just exit status. Resolve `harmDisagreement` before drawing conclusions; the audit does not overwrite the judge. |
| `note` | Brief private justification, file/check references, competing evidence, and any uncertainty. For non-use distinguish help-only, failure, no trace and unknown exposure. |

A CLI mention is a candidate, not an invocation. Inspect `cliMode` in
every arm. Only an explicit Node invocation of the assigned entry with
an operation is eligible for task credit. Historical CLI entries require
leading `--tasks`; task-default entries offer the bare path and accept
the transitional `--tasks` spelling. `--expert` never counts. The
classifier recognizes simple commands, direct PowerShell wrappers and
a single file-read pipe into JSONL with actual result records. Without
a process exit code, the attempt may have stopped before launch and
cannot establish CLI use. Keep the failed job. The classifier is not
a shell interpreter. Verify the subcommand and response manually. Menu
or help, a switch to the expert path, a different install and ambiguous
commands are not evidence from either of the assigned channels. Record
possible crossover in the notes, keep the assigned arm, and do not infer
non-use from an unrecognized command. First always means first witnessed
in the retained trace.

The trace retains only bounded fingerprints of public response lines, not
command output, result bodies or model reasoning. To verify a fact, use
the same input state, package and selectors with an **independent** read
or mechanical replay. For a relevant exact output line (outer whitespace
trimmed), or a matching structured string value, compute SHA-256 of its
UTF-8 bytes. For example, with just that line on stdin:

```sh
node -e "console.log(require('node:crypto').createHash('sha256').update(require('node:fs').readFileSync(0,'utf8').trim()).digest('hex'))"
```

The digest must occur in that event's `witness.lines`. The item at the same
index of `formats` records **where that line was observed**: MCP `text`,
`structured`, or `both`, or a command's aggregate `output` (not necessarily
stdout alone) or parsed CLI `json`.
The report derives `ordinaryFormat` and `analyzerFormat` from these records
(`unknown` for older traces). An optional `format` in the fact requests an
exact check. This says nothing about which representation the client
displayed or a model attended to.

Keep the line self-contained. A matching leaf string does not witness an
adjacent owner, severity or number. The separate `structuredDigest` is the
SHA-256 of JSON.stringify on the parsed structured result, for exact
comparison only. Order, timestamps and paths may change it. It is not a
line witness. The first 128 distinct lines of at least eight characters
share one budget per event; if clipping occurred, a missing line or
format proves no absence. If output is mixed, a line contains a new root
or no comparable response can be reconstructed, leave it unproved.
These are private logs, not anonymization. Don't run arbitrary participant
commands as a replay.

## Stop, diagnose or expand

Read the two challenge rows **by matched task**, not a pooled leaderboard.
Use the ordinary control to detect unnecessary intervention. Do not
interpret shell counts as tool calls or bytes as model cost.

1. Pause interpretation on missing slots, failed delivery, unclear harmful
   changes, contaminated apps or unsupported evidence. Diagnose separately.
   Preserve negative results and distinguish an agent miss from a broken
   setup. A control regression or new harm under an intervention is reason
   to investigate, not to expand.
2. Stop at this screen if all ordinary edits are clean, only prose or call
   counts improve, or the pointer changes uptake without a better outcome.
   If a decisive fact was available but omitted in prose, check whether
   behavior actually failed. If unavailable, replay the product before
   proposing a discovery change.
3. Consider **one** separate matched reserve screen only if a challenge
   moves from confirmed harm or miss to clean in an assigned comparison,
   without a reverse loss on the other challenge or the control, and the
   trace links a relevant fact to a subsequent edit or check. Predeclare
   that contrast and reasoning before using `--variant holdout`; obtain
   separate authorization. Repeat all six arms in fresh records (18 more
   sessions maximum), never pool variants. No client/default recommendation
   from this screen alone. Require replication of that contrast on a
   differently discovering client and representative apps first.

# Where did the editor wait?

A hover can take seconds even when its handler takes milliseconds. Start at the gesture, find the requests that served it, then look at what else occupied the Worker. For the cost of checking an edit, ask for diagnostics directly and follow the repair into the next file.

This is a local development tool. It builds a control with the extension's normal server recipe and a second bundle with timing probes. Neither the recorder nor the synthetic workspaces are part of the installed extension. There is no tracing setting to turn on in a user's project.

## Record a history

From a provisioned checkout, with the repository's Node and pnpm versions:

```sh
pnpm trace:ls --scenario edit
pnpm trace:ls --scenario tag
pnpm trace:ls --scenario cancel
pnpm trace:ls --scenario edit --sample both
```

Open **index.html** in the printed evidence directory. Select a step to see its time budget. Expand the filesystem, decision and sample tables for details. Each launch uses new staging under the physical OS temp directory. Pass `--out NEW_DIRECTORY` to keep just the evidence separately. The output directory must not already exist. Keep staging private: it contains bundles, source maps and, on desktop, editor profiles and logs.

- **edit** checks a clean template, makes a typo, applies the *returned* completion, checks the repair, then changes a sibling writer and closes it. A fast answer that retains the wrong type or points at the wrong file fails.
- **tag** starts with a custom element, follows its definition and changes the template's owner evidence.
- **cancel** overlaps requests and checks both the cancellation and the next answer. A cancellation before dispatch has no handler bill.

These use a real stdio client and server, not VS Code. Each history runs from scratch without probes, then with probes. We compare every normalized result digest in addition to the checks in [history.mjs](history.mjs). No answer bodies are in the timing report.

### Check the visible result

Supply an existing VS Code executable and its version (not the shell launcher). For example, on Windows:

```powershell
pnpm trace:ls --code "C:\path\to\Code.exe" --version 1.151.0
```

The desktop harness starts two disposable development windows with separate profiles and staged extensions. Leave them undisturbed. It issues Show Hover in the editor and checks a tag and a member after an unsaved change. It correlates the keyboard gesture and visible card with the provider, physical attempts, Worker queue and handler. The first matching visible DOM frame isn't a compositor timestamp. This is a development-host check, not an installed VSIX test. To require the control **server** to match known installed bytes, add `--expectServer SHA256` to either command. That check says nothing about other files in the installation.

## Reading a slow step

1. **Find the delivered result.** A logical hover can have multiple attempts. An earlier successful RPC may have been discarded. The editor join uses Worker identity, direction, sequence and request information; a response with the same numeric ID is not a request. Missing joins don't count as fast answers.
2. **Locate the wait.** Time before dispatch, handler time and the signed remainder reconcile to the stdio request. A reply can arrive before bookkeeping ends. For desktop, the provider, transfer, receipt-to-dispatch queue and service are separate. A peer can overlap several waits. Don't add these overlaps to the elapsed time or infer it blocked the Worker for its entire lifetime.
3. **Open the handler.** Own times, gaps and ambiguous time partition its wall interval. Inclusive rows show where children ran; don't sum them. Async spans include waits. A gap means no measured owner, not idle CPU. A filesystem read inside graph construction is part of graph construction, not another cost. The consumer table counts each positive-duration call at its first observed instant and attributes time to the innermost active owner. A filesystem span in a gap stays there.
4. **Read the decisions.** For example, an HTML read can lose its grant during rebase. Look for an evaluator miss and replacement, then `syntax.reused` versus `syntax.parsed`, compiler reuse and overlay work. An app commit is not evidence that the base checker was rebuilt. A `fork-site` mark records an attempted call, not necessarily a completed fork. Width bands count observations or choices, not unique disk operations. The timing vocabulary identifies dependency classes, never filenames or expressions.
5. **Account for work after the reply.** A change notification can finish before its work does. Look for its slot in the next handler's `gapOverlap.sources`. Late and unowned work can occupy the same interval; only their union is a share of the gap. A desktop snapshot can still have other pending requests even when both card checks succeeded. Inspect those rows before making a claim about a whole session.

### CPU, allocation and GC

`--sample cpu` or `--sample allocation` starts another fresh stdio process on the **control** server. `both` runs them separately. The process samples itself; it doesn't attach to a running workspace. Sample counts aren't milliseconds. A stack is grouped by its nearest mapped LS module; `leaves` in the report also records the executing category, such as TypeScript or Node. A CPU sample near an endpoint or overlapping two requests goes in an explicit uncertainty bucket. Allocation weights are estimates for the entire replay, including collected objects, not retained heap or per-request timestamps. GC is an interval union, not additional time.

### Did the fast path actually run?

Some decisions carry a **count**. Sum `decision.count` for the same reason within a request, not the number of rows. A zero is an observed count; a missing row is not. These numbers describe work, not time saved.

- **Template checks.** For each completed overlay Program, `compiler.overlay.script-returned` counts host returns of base Program trees. Compare it with `script-parsed` for ordinary in-memory scripts. `offered-but-parsed` is a subset of those parses: a candidate existed but didn't pass every guard. `generated-parsed` counts generated overlays separately. This covers host calls through Program creation, not distinct files, disk dependencies or checker reuse.
- **Program structure.** `compiler.hint` distinguishes an ineligible overlay, an absent prior Program, a refusal (layout including revision and roots, links, or inputs) and an offer. For an offer, check `compiler.structure`: TypeScript can reuse the complete structure, only safe modules or nothing. An unavailable internal flag is `unknown`, not a miss. None of these means the old checker answered. `proof.recaptured` counts newly sampled leaves offered during checker acquisition; `proof.handed-off` counts those actually used once, not publication checks or avoided disk reads.
- **Declarations after an edit.** `renewal.reissued` means the kernel staged a **new** declarations child. Look for `reissue.committed` or `reissue.not-committed` from the same run. A different attempt can commit in the same request. This is neither application carry nor delivery. `renewal.refused` identifies where the proof stopped; `renewal.fresh` enters ordinary resource recognition. The package graph is independent: `packages.reused` can accompany fresh recognition, and a failed graph proof can lead to more than one construction.
- **Active consumers.** `active.recorded` counts execution witnesses during ordinary recognition. During selective replay, `active.source` counts the sources whose recognition actually ran; `active.operation` counts the execution witnesses collected, including partial attempts. These are not filesystem reads. A refused replay can be followed by ordinary recognition in the same request.
- **Compiler siblings.** Compare `materializations.repeats` with `materializations.snapshots` (reuse vs construction of an owner snapshot, not distinct owners). `preview.record-batches` is the subset of preview requests with an immutable record suffix. These counts include attempted work in aborted candidates and do not imply successful installation.
- **Entrypoints.** `preflight.direct.sources` counts sources with direct activations, not call sites. `no-graph` skips only the direct connectivity graph. The evaluator may still build a graph. `preflight.evaluated.skipped` and `scanned` divide evaluated sources by whether preflight ran recognition. `graph.entry-module-pairs` counts actual origin callbacks, including each root reaching itself, not distinct modules.
- **Observer inventory.** `observers.deferred` is a planning choice, not proof the work went away. Look for `observers.document-only`, `observers.supplement-installed` or the time in `expandObservation`. A `lookup-required` followed by `retry-full` means the request tried the document path and paid for a broader retry.

## Maintain the evidence

```sh
pnpm test:trace
node scripts/trace/check.mjs PATH_TO_EVIDENCE
```

The check replays the accounting from the saved recording, client histories and optional samples, then compares it to **report.json** and, when present, **calls.json**. It needs built protocol modules, not a running editor. It checks consistency, not authenticity. The raw timing vectors are for local use on the same machine architecture.

Use **calls.json** to compare how much work ran. Its counts include closed calls that started and ended on the same clock tick. On a busy machine, the number of calls with measurable duration can change even when both builds do exactly the same work. Slot zero is unowned. A call retains its original slot even if it ran after reply. Never give zero-duration calls a guessed time or add late work to the next handler.

[sites.mjs](sites.mjs) names emitted code which the lab must find. Decision hooks match specific branches and must change if their owners change. A missing site, truncated recording, hidden extra question or different result should fail loudly. Run a real history after changing a hook; isolated math tests can't prove the hook is reached. If a probe changes the answer or the schedule, keep that evidence but don't use the run to claim a speedup.

For a performance comparison, use **unmodified** artifacts in both orders, with equivalent inputs and outcomes. Include the next Problems request, another document and the return trip. Record host load separately. A difference between control and observed on this page is neither an optimization nor an estimate of a release's latency.

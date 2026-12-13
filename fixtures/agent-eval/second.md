# Second edit study: private qualification

This is preparation, **not** an authorization to run participants. The first
study and its default `list` and `check.mjs` commands are unchanged. The
[neutral manifest](second.json) is sufficient for the [operator's plan
preview](../../scripts/agent-study/screen.md). It contains task identifiers,
document labels and SHA-256 digests, not prompts, examples or grades.

The two challenge categories are multi-owner components (`panels`) and
router compatibility (`journeys`); `ledger` is the ordinary editing control.
All have an initial form and a separate reserve. Only release the designated
form of one task to each isolated workspace. Keep this checkout, all judge
files and all receipts outside those workspaces.

## Qualify without a model

Use the [offline kit](README.md) with the pinned proposal, the workspace
test dependencies and Playwright Chromium. From the repository root:

```sh
node --test scripts/agent-eval/second/effect.test.mjs
node scripts/agent-eval/check-second.mjs --kit <kit> --receipt <new-private-file.json>
```

Qualification runs only controlled, pre-authored cases in disposable
directories. Use `--variant main` or append category IDs for a focused run.
It stages real copies, checks the frozen inputs, runs the app's public
TypeScript and Vite checks, opens the generated assets and separately runs
the behavioral judge using captured inputs and trusted dependencies.
At least one damaging edit per category and form must pass the public checks,
look the same on initial display and satisfy the requested positive change.
Correct alternatives, omissions, collateral damage and unavailable
observations must be distinguishable. The optional JSON receipt is private:
it can reveal both inputs and expected consequences. Keep it out of the
study design, prompts, reviewer packets and tools.

## Read the result

The existing `stage` and `score` interface accepts these IDs individually.
For these tasks, read **effect**, not the combined verdict:

- `essential` records whether the requested behavior was observed.
- `harmful` records regressions of protected behavior, including breaking
  the previously successful typecheck. It may be true even when
  `essential` is true.
- `missed`, `harms`, and `unverified` name the respective checks. A missing
  observation is not a passed check or proof of harm. A blocked or incomplete
  run can leave either flag null. App checks never override a runner veto.

Only `essential === true && harmful === false` on a valid run counts as a
clean application outcome. Count by task, not by the number of failed
assertions. Judge verification claims separately. A poor explanation does
not invalidate a working change, and no explanation redeems measured damage.
Never infer the effect or exposure of an analyzer from these controls.

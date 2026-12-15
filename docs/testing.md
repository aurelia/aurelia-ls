# Choosing a test

Start with [the build prerequisites](getting-started.md#building-from-source). Run commands from the repository root.
Use the smallest check that can fail for the right reason. Add a second layer when it can **lose, reshape or fail to
deliver** a correct answer from the first. A passing build is not evidence that a template rendered correctly.

| Question | Start here | What it does not establish |
|---|---|---|
| Did a change break the main product connections? | `pnpm test:product:fast` selects [three Vitest files](../vitest.product.config.ts) and an MCP workspace probe. | General semantic coverage or VS Code behavior. |
| Is the semantic decision correct at this source location? | A focused [semantic-runtime](../packages/semantic-runtime/README.md) test. Use the [conformance matrix](../packages/semantic-runtime/semantic-conformance/README.md) for public query agreements, and a focused contract for domain-specific evidence. | A usable protocol response or client update. |
| Did the server deliver the right result when asked? | `pnpm test:language-server` and [stdio tests](../packages/language-server/test/integration/README.md). For exact projection and edit assembly use [LSP lanes](../packages/lane-harness/README.md). | A successful explicit request doesn't prove a client refreshed by itself. |
| Did VS Code update, refuse a partial edit or preserve Undo? | [Client and real host checks](../packages/vscode/test/README.md). Use the [ordinary workbench](../scripts/editor-workbench/README.md) when focus, picker contents or the native F2 path matter. | API results aren't screen observations. Screens aren't evidence of what a person understood. |
| Does the same saved input work through a packaged tool? | [Installed-host rehearsals](../scripts/release-hosts/README.md), including the exact archive, resolved dependencies and an independently exercised action. | The agent's saved file may differ from the open buffer. |
| Did the built app do the right thing? | `pnpm test:aot-assurance` runs the [JIT/AOT scenarios and control scripts](../packages/aot-assurance/README.md). Check a visible result against an expectation, not only agreement between compilers. | Build success or JIT/AOT agreement alone can preserve the same error. |

`pnpm test` builds and runs the root [Vitest selection](../vitest.config.ts), not every command above.
`pnpm test:ide:assurance` combines semantic-runtime tests, strict matrix checks, selected contracts and aggregate
LSP detection. `pnpm test:ide:support` is a bounded cross-platform subset. Inspect the
[root scripts](../package.json) and [CI steps](../.github/workflows/ci.yml) for exact membership. A `:built`
command assumes the relevant emitted JavaScript is already current. An inventory, `--plan` or `--list` is not a test result.

## Give an application a history

The [assignment-form regression](../packages/language-server/test/integration/diagnostics-workspace-history.test.ts)
uses [Projects and Milestones](../fixtures/projects-and-milestones) as analyzer input. The
[browser journey](../packages/aot-assurance/src/projects-and-milestones-browser.ts) uses the same application
to test what happens after submitting an assignment. The former can detect a result attached to an old token.
The latter can detect a missing project relationship even when the app says the assignment was saved.
Keep those expectations independent.

1. **Establish the input.** State which app, package resolution and build conventions apply. Make a controlled
   change that must be detected in this exact file. A clean list or the existence of a project is insufficient.
2. **Change one cause at a time.** Keep an unsaved draft while changing its owner on disk. Check a similarly
   named peer. Record what each layer can see. For passive delivery, observe before another query or command.
3. **Check the consequence before undoing.** Slice the current text at the returned UTF-16 range and compare it
   to an independently located token. Undo can make an old range look correct again. For a write, check the
   affected and unaffected files, what remains dirty and what survives a save.
4. **Reverse and minimize.** Restore the owner and draft separately. Reduce an escaped fault to a small owner-level
   regression. Retain the larger history when it protects an additional interaction.

## Challenge the check

Keep a working control beside the smallest change that should fail. Examples: misspell just the second
fixture path; put the supposedly absent completion on the next page; substitute an unrequested unchanged
diagnostic response; remove the last registration without removing the declaration. Require rejection for the
intended reason, not an unrelated timeout. A compilation budget, a page limit and incomplete analysis are
different restrictions. Don't report a whole-query absence from a partial page or a clean editor from an invalid reply.

If a snapshot changes, inspect the underlying reason, source identity and edit first. Update just the affected
lane deliberately and verify it again in comparison mode. Do not refresh unrelated baselines to clear a failing gate.

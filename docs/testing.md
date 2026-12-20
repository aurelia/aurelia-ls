# Choosing a test

Start with [the build prerequisites](development.md#build-from-source). Run commands from the repository root.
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

## Did this test exercise this owner?

Use the opt-in [owner coverage command](../scripts/owner-coverage/run.mjs) after building the relevant packages.
It runs **one exact Vitest file** against one TypeScript implementation with an adjacent `out` JS/map pair.
It adds no build or install step and leaves default test selection alone. Selected tests still perform
their normal setup and side effects. From the repository root:

```sh
node scripts/owner-coverage/run.mjs --owner packages/semantic-runtime/src/kernel/store.ts --test packages/semantic-runtime/test/kernel-publication.test.ts --hit replacePublication --miss replaceOwnedPublication
node scripts/owner-coverage/run.mjs --owner packages/language-server/src/handlers/diagnostics.ts --test packages/language-server/test/unit/diagnostics.test.ts --name "omits only client-owned parser rows" --hit documentDiagnostics --hit isClientOwnedProjectConfigurationParserDiagnostic
node scripts/owner-coverage/run.mjs --stdio
```

`pnpm run coverage:owner` accepts the same flags. Use repository-relative paths with forward slashes.
`--name` is a literal fragment of one full test title. Repeat `--hit` or `--miss` to require a positive
or zero call count on a **unique raw V8 function name**. A missing function isn't a zero.

- **Worker:** the first example loads source, the second loads emitted JS under the normal aliases.
  The [provider](../scripts/owner-coverage/provider.mjs) selects the observed script *before* Vitest
  remaps it. Including both paths as a glob can merge synthetic zeros for the unused twin.
  Check `worker.script`, the executed test titles and the remapped counts. Vite can wrap or rename
  methods: a raw witness is not a generated-to-source position. Native worker loads such as
  `createRequire` lack a Vite wrapper offset and are rejected before remapping; executing the
  same JS path doesn't mean its offsets describe transformed code. Query and fragment variants
  also count as separate instances: the operation cannot assign their calls to a single owner.
  No subprocess coverage is inferred.
- **Stdio sample:** only `--stdio` collects the [diagnostic lifecycle](../packages/language-server/test/integration/diagnostic-pull-lifecycle.test.ts)
  server. It checks shutdown/exit on success so the child can flush its own profile. Ordinary teardown
  still hard-kills the server. Expect six handler calls, three native-configuration checks and zero
  client-owned parser checks in that HTML cycle. The Vitest worker did not run the handler. Keep
  these counts separate; other servers, extension hosts, Workers and browsers are not measured.

The command prints a fresh directory under `.temp/owner-coverage` or accepts `--out` with a **new**
directory under an existing parent. Keep it private: a raw child profile can be large and contain paths
and source data. Use `node scripts/owner-coverage/run.mjs --verify DIRECTORY` to recheck the original
receipt, evidence and selected files without rerunning tests. This is local consistency checking, not
proof that every dependency was rebuilt. A failed test, missing or ambiguous script, stale selected
emit or absent required profile fails the command; don't count an incomplete run as untouched code.

Run the collector controls with `node --test --test-concurrency=1 scripts/owner-coverage/*.test.mjs`
after building semantic-runtime. Coverage helps find a path to challenge. It doesn't establish that
the assertion would catch a bad result, or how the implementation scales.

## Would the test notice the wrong answer?

For a migration, try swapping the old and new readings while leaving
`changed` alone. Then substitute another file with the same basename.
The [asset checks](../packages/semantic-runtime/test/framework-freeze-vite.test.ts)
derive the path and the exact encoded URL from the application, not from
another projection of the same report. The
[lifecycle checks](../packages/semantic-runtime/test/framework-versions-lifecycle.test.ts)
also require advice that makes sense for the **destination** of a rollback.

For a rename, try adding a plausible extra edit. Then leave the edit list
alone and give a second component the proposed name. The first challenge
tests the [set of edits](../packages/semantic-runtime/test/semantic-conformance-rename.test.ts);
the second tests the [meaning of a tag that wasn't edited](../packages/mcp/test/saved-rename.test.ts).
Even perfect execution coverage of the existing checks won't tell you
which of those promises is missing.

## Give an application a history

In [Projects and Milestones](../fixtures/projects-and-milestones), rename the
assignment form's `title` field to `topic` and save **only the class**. A user
can still type a title, submit the form and see “Assignment saved.” Open
the project they chose. The assignment is there, but its title is empty.
The input wrote to `title`; the submit handler read `topic`.

The [assignment history](../scripts/application-histories/README.md) holds
that moment long enough to ask three different questions:

- The [editor](../packages/language-server/test/integration/diagnostics-workspace-history.test.ts)
  has an unsaved repair. Does the error disappear at the repaired binding
  while a separate problem in the draft stays put?
- An [MCP client on the same workspace](../scripts/application-histories/editor-and-mcp.mjs)
  can only see the saved files. Does it still identify the old binding?
  Can it tell that its earlier rename plan is stale?
- The [production watcher and a fresh JIT build](../packages/aot-assurance/test/assignment-history.mjs)
  have to agree on what was actually submitted. Check the title in both
  the list and the project, then follow the link to the detail view.

Share the input changes, not the expected answers. The review form uses
the same field name and should keep working throughout.

1. **Establish the input.** State which app, package resolution and build conventions apply. Make a controlled
   change that must be detected in this exact file. A clean list or the existence of a project is insufficient.
2. **Change one cause at a time.** Keep an unsaved draft while changing its owner on disk. Check a similarly
   named peer. Record what each layer can see. For passive delivery, observe before another query or command.
3. **Check the consequence before undoing.** Slice the current text at the returned UTF-16 range and compare it
   to an independently located token. Undo can make an old range look correct again. For a write, check the
   affected and unaffected files, what remains dirty and what survives a save.
4. **Reverse and minimize.** Restore the owner and draft separately. Reduce an escaped fault to a small owner-level
   regression. Retain the larger history when it protects an additional interaction.

### Put an edit in the middle of a request

An inlay hint can say exactly the right thing in the wrong place. Start with
`<input value.bind="label">`. The editor asks where to put `: twoWay`. Before
the server answers, insert a comment at the front of the line and change
`label` to a missing property. The binding is still two-way, but its name
has moved. Which version did the server read?

The [stdio test](../packages/language-server/test/integration/lsp-stress.test.ts)
holds the client's reply to `workspace/configuration`. While the hint is
waiting, the client sends the edit and asks for diagnostics. The missing
property in that **second** response proves the server has seen the change.
Now release the settings reply. The original request must fail with
`ContentModified`, not return a hint from the new line. A fresh request
after restoring the input must put the hint just after `value.bind`.

The order comes from the protocol, not a sleep. Repeat with a close and
reopen at the same version number to catch a guard that compares only versions.

## Challenge the check

Keep a working control beside the smallest change that should fail. Examples: misspell just the second
fixture path; put the supposedly absent completion on the next page; substitute an unrequested unchanged
diagnostic response; remove the last registration without removing the declaration. Require rejection for the
intended reason, not an unrelated timeout. A compilation budget, a page limit and incomplete analysis are
different restrictions. Don't report a whole-query absence from a partial page or a clean editor from an invalid reply.

If a snapshot changes, inspect the underlying reason, source identity and edit first. Update just the affected
lane deliberately and verify it again in comparison mode. Do not refresh unrelated baselines to clear a failing gate.

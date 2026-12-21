# Checking edits through the VS Code workbench

The [extension-host suite](../../packages/vscode/test/README.md) can inspect
documents and provider results. This complementary Windows check exercises the
**ordinary renderer**, including the native rename input, command palette, diff
tabs, confirmation dialogs and built-in TS and HTML providers. It doesn't load a
test extension or intercept any APIs. Use it when changing editor behavior, not
as a benchmark or in place of release qualification.

From a built checkout, supply the matching, trusted local VSIX and an extracted
English VS Code for Windows. No download, packaging or Marketplace install is
performed. For example, in PowerShell with the archive path in `$vsix`:

~~~powershell
$code = 'packages/vscode/.vscode-test/vscode-win32-x64-archive-1.147.0/Code.exe'
node scripts/editor-workbench/run.mjs --code $code --vsix $vsix
~~~

For the minimum host use `1.91.0` in the same path. Use `--only preview` to
isolate a journey. If another checkout built the VSIX, supply its matching
`packages/vscode` directory with `--extension-root`. The driver checks the
archive against the build, installs it once into a disposable extensions
directory, and verifies the installed inventory before and after the checks.

Each window gets a new profile and a copy of the
[aliased bindable fixture](../../packages/semantic-runtime/fixtures/pressure/aliased-bindable-surfaces)
with the checkout's framework dependencies linked as in other host tests.
On current VS Code, `--user-data-dir` alone does not isolate application
storage shared between profiles. The installer and window also direct
`--shared-data-dir` inside their disposable user data. The 1.91.0 control
has no such store or flag.
Use an isolated developer machine: the driver starts headless VS Code with a
local ephemeral debugging endpoint and workspace trust disabled for this
fixture. It never uses the developer's opened folders or normal profile.
The console prints the temporary output root; inspect `result.json`, the
per-window screenshots, UI text, application and logs there. A failed
journey stops the run. The temporary area includes package links.

## Compare a published build with a candidate

Use the **trusted release archive and the matching packaging receipt**, not a
rebuild of its tag. The version number alone doesn't identify either artifact.
For example, with `$release`, `$receipt` and `$vsix` pointing to those local files:

~~~powershell
node scripts/editor-workbench/compare.mjs --code $code --vsix $vsix --reference $release --receipt $receipt
~~~

This installs each package separately. It checks the reference digest and
verifies the installer's manifest transformation against the archived
`package.json`, not today's source. The candidate must still match its own
build (use `--extension-root` as above). The executable and starting fixture
hashes must match across runs. Keep `result.json` with both screenshot trees.

The comparison uses only shared capabilities. It records whether a known
argument error survives opening an app directly (`single`) versus opening
its parent (`nested`), whether renaming the primary bindable updates
`defaultProperty`, and which files a refused rename actually changed. It
doesn't assume the release has any particular bug. The candidate must meet
the current behavior checks. Host failures, missing unrelated diagnostics
and timeouts fail the run rather than counting as improvements.

Use `--only` with `single`, `nested`, `typing`, `primary`, `capture`, `resource`,
`available`, `related` or `explain` to isolate a comparison. The full candidate
run below also covers newer commands the published extension may not have.

## TypeScript 7 rename interaction (opt-in)

This **separate Windows x64 check** requires a trusted local copy of the
[TypeScript 7 extension](https://marketplace.visualstudio.com/items?itemName=TypeScriptTeam.native-preview)
(`TypeScriptTeam.native-preview` 1.0.2, Windows x64 VSIX; SHA-256 pinned in
the script) as well as the candidate. It installs both in the disposable
extensions directory. It doesn't download either extension. Tested with
VS Code 1.150.0. Use the same `--extension-root` option as above if needed.

~~~powershell
node scripts/editor-workbench/native-rename.mjs --code $code --vsix $vsix --native-vsix $nativeVsix
~~~

The window opens HTML **before** TypeScript so the native provider can
register after Aurelia. F12 on `greeting` goes to the declaration. F2 to
`item` would capture a repeat local and must leave both files unchanged.
F2 to `salute` must edit the declaration, script read and template together;
one Undo must restore all three. Finally F2 on a script-only local must
reach the native TypeScript server. Keep the private trace and screenshots
with `result.json`; this tests provider interaction, not native checker
support for Aurelia templates.

## Candidate journeys

| Journey | What to look for |
|---|---|
| `related` | With Find active, Alt+R toggles regex. With Find closed, it opens the related script and returns to the template. |
| `explain`, `explain-source` | On `value.bind`, check the invoked dialog shows the authored value once and the target property. Exercise dismissal and **Show attribute** in separate windows. Verify selection of the name after navigation, then type, undo and save without changing source. Reference comparisons keep the earlier title and dismissal control. |
| `available` | Remove a resource registration with the picker open. The old selection must not navigate. Open an unaffected attribute, restore the registration and navigate to the component. |
| `review-interrupt` | Type over a route id during a multi-page review. No obsolete picker may take the keystrokes. The new review must use unsaved input, and Undo must restore all 60 changed links. |
| `typing` | Type successive incomplete and incorrect member names, repair, undo, redo, save a mistake, close, reopen and repair again. Keep the unrelated Problem and exact UTF-16 locations; verify hover and F12 on the corrected file with its original BOM and CRLF. |
| `nested` | Open the parent of two projects with identical file and component names. A string argument is wrong in one but a number is correct in the other. Repair one, navigate in the other and undo in the first. |
| `retire` | Disable and reactivate the extension's analysis in the disposable folder while HTML F2 is open. The old request must not fall through to a local tag edit, and the next valid F2 must change both tags and the declaration. |
| `focus` | Type in a sibling editor, close an inactive rename diff and keep typing. The previous picker must not return or consume any of the new text. |
| `framework-review` | From a script, compare the installed RC.2 compiler with RC.1, inspect a changed `<let>` binding and open its exact range in the template. Follow both #2595 targets into the read-only inventory, examine a lazy route factory under the same pin, then return to the navigation site. Neither handoff should offer an edit. |
| `review` | Change a closed route declaration after the picker opens. Recheck instead of presenting the obsolete explanation, and verify the new destination. |
| `review-search` | Check that 60 identical links share URL entry checks but remain 60 separate sites. Search for the last location, navigate to the correct line and resume there. |
| `review-choice` | Compare the historical read-only router pin, then switch to an independently owned sibling app with the same file names and a different route table. |
| `review-guide` | Open the bundled guide, close its tab, return to the project and cancel without writing. |
| `review-history` | Mark and reopen a manual check. Apply a change that takes the site out of Changed. Its old link and old written address must still be visible as historical reminders, without carrying forward a checkmark. Undo and verify the file. |
| `migrate` | Review a link with an unsaved line in the file. Inspect different results for the original link and written address. Preview, confirm and save one of two identical links, then undo once without losing the draft. |
| `migration-stale` | Change only the route table during final confirmation. Check refusal, fresh results and exact source after saving. |
| `migration-shared` | Filter to changed placements. Verify that a hidden unchanged placement blocks a shared template edit. Preview the root router call across both placements, apply to a closed TS file, open the changed method and undo there. |
| `opening` | F2 as soon as the extension starts loading its server. A TS edit alone is insufficient. `phase.txt` records whether normal registration was already logged; the [unit tests](../../packages/vscode/test/features/rename/activation-rename.test.ts) control the race deterministically. |
| `capture`, `resource` | TS rename into a template local and an invalid HTML component rename. Both must visibly refuse without a built-in fallback edit. |
| `primary` | Renaming a custom attribute's primary bindable from a named option also moves its literal `defaultProperty`. The unqualified `display-hint.bind` stays as written. Check all five edits and undo once. |
| `undo` | A computed public alias survives rename, one undo and one redo, including the initially closed view. |
| `closed` | F2 on the caller changes a public binding in three files, with both child files initially closed. Undo once and save the caller alone. The children are still renamed on disk. A fresh preview must use their restored text. Cancel it, save without another Undo, then Redo and check all five sources. |
| `preview-draft` | Start the same rename through **Aurelia: Preview Rename** with a pending edit in the caller. Applying the plan must leave all three files unsaved. Run the same recovery and verify the draft survives. |
| `preview` | Inspect an unobscured read-only diff, close it, confirm all replacements, then undo once. |
| `stale` | Add a new reference to a third file while confirmation is open. Reject the old plan and require the extra reader in a fresh proposal. Dismiss without applying. |
| `recheck` | Add just a comment instead. Reject the old confirmation, request the same two-file proposal anew, explicitly confirm and undo. The comment must survive both steps. |
| `quickfix` | Add the missing member externally while its Quick Fix menu is on screen. Accepting that same action must not add another declaration. |
| `route` | Accept a suggestion without overwriting query or fragment, undo, then prove a proposed destination on hover doesn't change the active definition. |

The partial save is deliberate: it gives a repeatable checkpoint without racing
the workbench. A real **Save All** issued before the restored editors appear
can also miss a file. Wait for each target, not just the first dirty tab.
The [extension-host tests](../../packages/vscode/test/extension-host/suite/rename-undo-redo.test.cjs)
also inspect the buffers. The renderer alone cannot tell you what is in a
closed file's unsaved buffer.

The checks use Playwright against the launched workbench. DOM or keyboard
changes can break the driver: review the failing snapshot instead of
substituting a direct provider request or trusting a success notification.
These journeys assert visible transitions and recovery, not elapsed time or
the number of internal requests per keystroke.

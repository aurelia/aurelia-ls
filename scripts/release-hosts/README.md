# Rehearse installed hosts

These are opt-in functional probes, not a build, publish step or performance
suite. Keep the existing VSIX artifact, installed extension, MCP release and
project-local probes. The default comparison starts at the **published VS Code
0.6.0 and MCP 0.4.0**. Supply the actual released archives. A build from
the same commit, even with the same version, can have a different digest.
See the SHA-256 pins in [pairing.mjs](pairing.mjs); update them and the
behavior that distinguishes the hosts together when the baseline moves.

Both the released MCP and the candidate must answer on **two separate
stdio connections** to the same installed `au-mcp.js`: the default task
menu and explicit `--expert` for raw evidence. Check `menus` in the
receipts. The SDK can check returned text and structured data, **not**
downstream tool filters, client clipping or model behavior. For real client
setup see [verify the checker](../../packages/mcp/docs/providers/README.md#verify-the-checker).

Run from the repository root with installed development dependencies, Node
with its matching npm, and tar. Use a disposable machine or private temp paths
outside workspace resolution. npm uses `--ignore-scripts`. Add `--offline` to
the install probes for a populated npm cache; this is **not** network denial
for an application. Use only trusted artifacts: these checks execute code.
On Windows, if esbuild reports a sharing violation reading an ancestor
of a disposable app, set `TMP` and `TEMP` for the process to a fresh private
directory **outside** that tree and any workspace. A subfolder under the
same locked temp directory still makes Vite traverse it.
Fresh JSON output paths are required; a partial file without `verified: true`
is not a pass. Keep receipts private: they contain absolute paths, hashes and
fixture text. Temporary installations remain for inspection and follow-ups.

Use the [registration checks](registration.md) to compare mounted resource
scope, package edits and rename authority with actual Vite browser behavior.

## Installed MCP and the checker boundary

Use the SHA-256 from the release receipt. Generate the documentation
reference from the full **bundled docs revision**, not the Aurelia working
tree or the tarball's inventory. At the pinned baseline that revision is
`4ff60906593bdedc9f9dc6003606ba138df87f0e`.

```sh
node scripts/release-hosts/corpus.mjs --reference aurelia "$docsRevision" > "$out/docs.json"
node scripts/release-hosts/checker.mjs "$tarball" "$sha256" 5.9.3 "$out/local.json" --reference "$out/docs.json"
node scripts/release-hosts/checker.mjs "$tarball" "$sha256" 6.0.3 "$out/tools.json" --layout sidecar --reference "$out/docs.json"
node scripts/release-hosts/checker.mjs "$tarball" "$sha256" 5.8.3 "$out/below.json" --layout negative
node scripts/release-hosts/checker.mjs "$tarball" "$sha256" 7.0.2 "$out/reject.json" --layout negative
node scripts/release-hosts/checker.mjs "$tarball" "$sha256" 7.0.2 "$out/separate.json" --layout sidecar --reference "$out/docs.json"
node scripts/release-hosts/checker.mjs "$tarball" "$sha256" 7.0.2 "$out/alias.json" --layout dual --reference "$out/docs.json"
```

Repeat the three TS7 checks for `7.1.1-rc` with fresh receipt names. Use
`--check-guidance` on candidate builds, including the negative controls.
Successful calls must identify the analyzer and workspace relationship in
both text and structured answers without recommending an incompatible peer.
Omit this flag for historical packages.

For a guest OS, copy just `checker.mjs`, `corpus.mjs`, `install.mjs`, the
reference and the tarball. Use the guest's own Node, npm and temporary
directory. A useful x64 Windows/Linux sample of the advertised range:
22.13.0 × 5.9.2 and 5.9.3, 22.23.5 × 6.0.3, 23.11.1 × 5.9.3,
24.14.0 × 6.0.3, 24.22.3 × 6.0.2. Repeat sidecar and experimental probes
on 24.14.0. This samples versions, not every platform or peer combination.

- **Local:** verify lock integrity, manifest, launcher and shared chunk
  bytes, shim, checker resolution, real stdio tools, section content,
  emoji/CRLF spans and repair. Compare task file checks with raw reports
  and verify the project summary's checker in both text and structured data.
  Require a represented template even for **zero** diagnostic rows.
- **Sidecar:** start supported tools with a missing app installation, then
  install without restarting. Compare TypeScript's actual module admission
  and template diagnostics through a nearer mapping and restoration.
- **Negative:** require missing-entry failure, npm peer rejection on each
  side of the supported range, and failure on a deliberately omitted checker.
  With `--check-guidance`, then make only that unsupported version available
  in the parent directory to reproduce the lookup after a warning-only
  install. TS7 lacks the required API; **5.8.3 has it** but is below the
  floor. Every executable in both modes must exit with advice on stderr
  and no protocol output. Do not bypass peer requirements for real use.
- **TS7 sidecar / dual:** an independent native app or a TS6 compatibility
  alias next to native TS7. Exercise both CLIs, rename, a removed option and
  Unicode template-literal inference. **Green means the checker divergence
  was reproduced**, not TS7 support. The pinned alias has a 6.0.2 manifest
  but exposes the 6.0.3 API. Check both independently of the native CLI.
  This is not a native TypeScript editor-provider test.

## Installed editor server + installed MCP

After separate private installation and verification on the same VS Code
version, adapt each verified VSIX manifest and extension directory:

```sh
node scripts/release-hosts/editor-input.mjs "$manifest" "$vsix" "$extensionDir" "$vscodeVersion" > "$out/candidate.json"
node scripts/release-hosts/editor-input.mjs "$releaseManifest" "$releaseVsix" "$releaseDir" "$vscodeVersion" > "$out/release.json"
node scripts/release-hosts/paired.mjs --release "$out/release.json" --candidate "$out/candidate.json" \
  --published "$publicTarball" --tarball "$tarball" --sha256 "$sha256" \
  --vsix-sha256 "$vsixSha256" --typescript 5.9.3 --mixed --template-import --native --out "$out/paired.json"
node scripts/release-hosts/checker-editor.mjs "$out/candidate.json" "$out/separate.json"
node scripts/release-hosts/checker-editor.mjs "$out/candidate.json" "$out/alias.json"
```

Use the candidate archive digests from the independent packaging receipt.
`--vsix-sha256` checks the candidate VSIX against that additional pin;
without it the VSIX is checked against the supplied editor input. The probe
re-reads the installations across the upgrade and before accepting the result.
It checks the installed RC packages against the release census, not just
against the lockfile. A scripted source transition must not overwrite
unexpected file contents and hide a write by one of the hosts.

Repeat with `6.0.3` and with current and minimum editor installations.
The host labels and commit come from the supplied inputs; the probes
compare the entire installed extension to the VSIX, including client,
server, schemas and checker libraries. VS Code may add `.vsixmanifest`
(checked against the archive) and rewrite `package.json` (compared as
JSON except installer `__metadata`). Only the protocol client comes from
the source checkout. These are
Node stdio sessions, **not** installer, Electron, extension, UI, native
provider or Worker acceptance. The last two commands consume a local TS7
receipt and its still-intact fixture, using in-memory changes only. They
require `inputs` from the checker run: digests of the app outside
`node_modules`, the workspace TypeScript manifest and compiler launcher.
Re-run the checker for older receipts. This does not re-verify every
transitive dependency or launch the native compiler again.

`paired.mjs` always stages clean RC.1 and RC.2 Harbor Board apps together.
Add `--template-import` to replace alpha's global JavaScript registration
with only a local HTML import of the linked package. Both current sides
must find the implementation in alpha and exclude it from beta. Keep a
run of each registration style. The standalone command
`node scripts/release-hosts/stage.mjs --typescript 6.0.3` stages just the
base apps and records importer-resolved packages and lock evidence. The
apps intentionally differ in registration and route IDs. A difference
between apps does **not** by itself establish a release regression.

### Upgrade one host at a time

The candidate **tool pair** reviews a proposed **framework** change.
By default that review still uses the historical router target
`redesign-2595-a46dfd2565`. For tools that support the full snapshots, run
another pass with `--review-profile candidate-5e3888dfe6` or
`--review-profile freeze-5ca34bb1f0` and a fresh output. The former is a
local comparison input and the latter the older freeze, not npm versions.
The installed frameworks stay on RC.1 / RC.2. The command checks the exact
target revision as well as placements and proposed edits; a matching
destination does not make these targets interchangeable.

With `--mixed`, the two matching pairs are followed by `editorOnly`
(candidate VSIX, published MCP), `mcpOnly` (published VSIX, candidate
MCP) and `rollback` (published pair again). All use the same staged files,
checking hashes before and after each session. Fresh processes test
coexistence and recovery, **not** in-place package replacement or stale
processes that outlive an upgrade.

To tell the hosts apart, the probe adds a reservation input to beta. Its
`disabled.bind` shorthand names both a view-model field and the browser
property. Rename the field to `locked`: the released tools also rename the
native target, leaving the input enabled. The candidate must withhold the
entire proposal, locate the implicit binding and suggest making the value
explicit. With `disabled.bind="disabled"`, both builds must propose exactly
three edits, leaving the target intact. Restoring shorthand must invalidate
the explicit proposal's recheck. Inspect `binding` for each pair: the editor
and the two MCP surfaces must each follow **their own** build, including
after reconnect.

Use `--historical` only with the earlier **0.5.5 VSIX and 0.3.4 MCP**
archives as the release inputs. That separate regression control compares
the HTML-only import with `--mixed --template-import` instead of testing
shorthand. Only the pinned 0.3.4 digest launches the query menu by default;
a failed task connection never selects that fallback.

### Other checks

1. Optional `--native` uses installed tsc, production Vite and Playwright's
   Chromium (already installed) with in-memory page responses to check the
   linked card and observed click, address, reload and nested imperative
   outcomes. It runs the published frameworks, **not** a proposed router.
   In the current comparison, after the servers close it also exercises the
   verified edit sets in the disposable app. `native.binding` records the
   actual disabled state before and after each rename while the displayed
   field stays true. The original source bytes are restored.
2. All pairs compare ownership, definition, rename and
   capture refusal, and dirty editor vs saved disk diagnostics. Check the
   workspace-relative task against a wrong project and the intended one.
   Follow the task baseline through a save. A disconnected
   client must reject calls; a new process must recover without treating
   the old baseline as valid.
3. Both products upgraded only: [router migration](../../docs/router-migration.md)
   against the selected comparison target, no active upgrade.
   Check sibling scope, declarations, both placements and
   history across different page sizes, and the precise one-edit proposal.
   Follow the task's own site and proof calls. Compare historical link and
   address destinations separately; don't compare opaque IDs across hosts.
   Change a closed route table, restore, then withhold just beta's nested
   router to reveal the hoisted version. Both must invalidate old evidence
   without a watcher or source edit at the selected site. The probe does not
   apply the proposed edit.

Fast controls without network or builds:
`node --test scripts/release-hosts/*.test.mjs`.

# Rehearse installed hosts

These are opt-in functional probes, not a build, publish step or performance
suite. Keep the existing VSIX artifact, installed extension, MCP release and
project-local probes. The controls here use the **published 0.5.5 VSIX and
0.3.4 MCP bytes**, not matching version strings. When advancing the baseline,
check the editor pin in `paired.mjs` and the historical server pin and
launch contract in `install.mjs` against independently verified releases.

Exactly the pinned 0.3.4 server starts with the query menu by default.
For candidates the probes require **two separate stdio connections** to
the same installed `au-mcp.js`: the default task menu and explicit
`--expert` for raw evidence. No retry in another mode. Check `menus` in
the receipts. The SDK can check returned text and structured data, **not**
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
  --typescript 5.9.3 --native --out "$out/paired.json"
node scripts/release-hosts/checker-editor.mjs "$out/candidate.json" "$out/separate.json"
node scripts/release-hosts/checker-editor.mjs "$out/candidate.json" "$out/alias.json"
```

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
with only a local HTML import of the linked package. The shipped control's
definition, hover and inventory are recorded without assuming they work;
the candidate must find the real implementation and exclude it from beta.
Keep a run of each registration style. To get a separate workspace run
`node scripts/release-hosts/stage.mjs --typescript 6.0.3`. Its receipt records
importer-resolved package identities and lock evidence. The apps intentionally
differ in registration and route IDs, so different outcomes do **not** by
themselves establish a release regression.

Use **`--mixed --template-import`** for the one-host-upgrade control.
After both matching pairs, `editorOnly` uses the candidate VSIX with the
published MCP; `mcpOnly` uses the published VSIX with the candidate MCP.
Check `linkedCard.definition` and `hover` against the editor's own control,
and `linkedCard.alpha` and `beta` against the MCP's. A working definition
in the upgraded editor does **not** prove the old server saw the package.
All pairs use the same staged files, verifying their hashes before and
after each session. Fresh processes test coexistence, not an in-place
upgrade or stale processes after replacing package files.

1. Optional `--native` uses installed tsc, production Vite and Playwright's
   Chromium (already installed) with in-memory page responses to check the
   linked card and observed click, address, reload and nested imperative
   outcomes. It runs the published apps, **not** a proposed router.
2. All pairs compare ownership, definition, rename and
   capture refusal, and dirty editor vs saved disk diagnostics. Check the
   candidate's workspace-relative file against a wrong project as well as
   the intended one. Follow the task baseline through a save. A disconnected
   client must reject calls; a new process must recover without treating
   the old baseline as valid.
3. Both products upgraded only: explicit [pinned comparison](../../docs/router-migration.md),
   no active upgrade. Check sibling scope, declarations, both placements and
   history across different page sizes, and the precise one-edit proposal.
   Follow the task's own site and proof calls. Compare historical link and
   address destinations separately; don't compare opaque IDs across hosts.
   Change a closed route table, restore, then withhold just beta's nested
   router to reveal the hoisted version. Both must invalidate old evidence
   without a watcher or source edit at the selected site. The probe does not
   apply the proposed edit.

Fast controls without network or builds:
`node --test scripts/release-hosts/*.test.mjs`.

# Registration checks on installed tools

A card can exist in the source tree, appear in a package's type declarations
and still not be registered for the template at the cursor. This exercise
tests a *mounted* application with the same tag at three sites: the owner,
a child component's own template and an independently bootstrapped sibling app.
A sibling that is not running or a page where the tags aren't attached does
not count as a successful negative control.

## Run

Follow the [host setup](README.md), including the editor installation
receipt, matching tarball SHA-256 and Playwright's Chromium. Use new private
output paths for each run. Omit `--offline` to populate an empty npm cache.

```sh
node scripts/release-hosts/registration.mjs --candidate "$installed" --tarball "$tarball" --sha256 "$sha256" --app beta --typescript 6.0.3 --offline --out "$out/beta.json"
node scripts/release-hosts/registration.mjs --candidate "$installed" --tarball "$tarball" --sha256 "$sha256" --app alpha --typescript 5.9.3 --offline --out "$out/alpha.json"
```

`alpha` uses published Aurelia RC.1 and `beta` RC.2. The other app is the
negative control. The editor server runs over stdio in Node, **not** the
VS Code UI. MCP uses a separate fresh npm install, not checkout output.
The editor and MCP may use different analyzers; the receipt identifies each.
Use a task-capable candidate. Compare the default `aurelia_explain` and
`aurelia_rename` decisions with a separate `--expert` connection. The
expert cursor query also distinguishes the mounted compilation lane from
authoring suggestions; a matching tag name alone cannot establish that.

To isolate a browser discrepancy, run just the published applications:

```sh
node scripts/release-hosts/registration.mjs --native-only --app beta --offline --out "$out/browser.json"
```

Only `nativeVerified: true` is possible for that run. Require exit zero and
`verified: true` for the integrated comparison. A partial receipt, or a
list of mismatches on an earlier installation, is not a pass. Inspect
`phases[].digests`, `phases[].native` and `phases[].hosts` together.

## What must agree

1. Each [fixture phase](registration-fixture.mjs) builds via the installed
   Vite plugin. Chromium runs the in-memory production outputs and checks
   exact text, including an independently changing ferry label. The actual
   owner is a conventional paired template or an explicit default markup
   import, never an unmounted authoring preview. The initial namespace case
   and the sibling also run the installed application compiler.
2. The namespace is a value supplied to registration, not a list of symbols
   visible to TypeScript. Check `[kit]` against named and member registration,
   local re-exports, competing aliases in either order, a local alias over a
   global registration, and an export-name collision with reversed declaration
   order. Module and class `register` callbacks must not grant every exported
   class. An aliased HTML import with only static `$au` is different from one
   with decorator metadata: the ordinary registration key can survive the
   alias syntax in the former. These are observations on the pinned packages,
   not assumptions about a future bundler or framework.
3. Both tools observe byte-identical saved inputs to those rendered. Keep an
   editor and an MCP process alive, including the redirects of the closed
   package manifest and edits to its implementation. The declaration stays
   unchanged. A template cursor must select the exact implementation and
   source span or correctly select nothing; inventory membership is not proof.
4. A package tag may navigate without being editable. Both prepare and rename
   must refuse the external target. The owner method must still produce exactly
   two corresponding edits in the component source and template. Compare the
   plans without applying them; verify the fixture bytes remain unchanged.

Fast fixture controls run with `node --test scripts/release-hosts/*.test.mjs`.

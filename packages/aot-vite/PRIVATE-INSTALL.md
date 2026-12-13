# Private client builds and development on Aurelia RC.2

This is a private npm installation rehearsal for production client builds,
watch and local development, not a publication or a claim about a future Aurelia version.
Use Node 22.13+ (on the 22 line) or Node 24, npm, Vite 8.2.2, TypeScript 6.0.3
and the published Aurelia 2.0.0-rc.2 packages. The two private packages are
ES modules. The browser uses the application's ordinary Aurelia installation;
there is no link recipe, alternate DI instance or local source alias.

## Build and check the kit

From the repository root with the workspace prepared, use a **new** destination:

```powershell
pnpm --filter @aurelia-ls/aot-assurance build
$kit = Join-Path ([System.IO.Path]::GetTempPath()) ("au-kit-" + [guid]::NewGuid())
node packages/aot-vite/scripts/pack-private.mjs $kit
node packages/aot-assurance/scripts/probe-private-install.mjs $kit --keep
```

The build produces the adapter, provider and shared semantic runtime. Pack
**after** building, with source and build outputs held fixed. The packer stages
only production JS, declarations and private manifests. It replaces workspace
references in the staged copies only. The provider bundles semantic-runtime
and declares its registry dependencies explicitly: npm does not install a
bundled package's missing dependencies on its behalf. The directory contains
two tarballs and `manifest.json` with SHA-256 digests. Nothing is published or
linked. A changed build needs a new kit, even if the package versions match.

The check requires the assurance package's Playwright Chromium. It creates a
fresh npm consumer in the OS temporary directory, copies in the tarballs, runs
`npm install --ignore-scripts` and `npm ls --all`, checks type resolution, then
builds the copied [local templates](../aot-assurance/fixtures/local-templates)
and [compatible hooks](../aot-assurance/fixtures/compatible-hooks) applications
using the [installed consumer](../aot-assurance/scripts/private-consumer.mts).
The consumer imports only the installed packages. The assurance runner stays
outside the installation, serving the resulting static files, exercising both
JIT and AOT lanes in Chromium, and changing one byte in a fetched, minified
instruction to verify the predicted DOM difference against its source map.
The compatible fixture must fail in strict mode, then produce **the original
JIT bytes** and no compiled templates in compatible mode.

The JSON result includes installed versions, the lockfile digest, upstream
declaration diagnostics and browser checks. The upstream RC.2 declarations
have errors even without any private code (including missing identifiers in
`@aurelia/kernel` and `@aurelia/runtime`). The fixtures use their own
`skipLibCheck` setting. The separate consumer check includes the private
declarations and requires identical diagnostics to an official-plugin-only
control. Omit `--keep` to remove a successful temporary installation.
Failures leave the installation path on stderr.

## Try it in an independent application

For an npm project already on Aurelia 2.0.0-rc.2, copy both tarballs into the
project and install them together. Keep the framework packages imported by
generated modules available to Vite, all at the same RC.2 version.

```powershell
npm install --save-dev --save-exact ./aurelia-ls-aot-0.1.0.tgz ./aurelia-ls-aot-vite-0.1.0.tgz vite@8.2.2 typescript@6.0.3 @aurelia/vite-plugin@2.0.0-rc.2
```

With a regular `index.html`, a `tsconfig.json` including `src` and the
application's usual bootstrap, put this in **vite.config.mjs** and run
`npx vite build` from the application directory. Do not also install the
official plugin in the plugin array: the preset includes it. If building
programmatically, keep the driver outside application source (for example
in `scripts/`). A top-level `build.mjs` can introduce apparent runtime
imports of build tools and prevent strict configuration replacement.

```js
// vite.config.mjs
import { defineConfig } from 'vite';
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { aureliaAot } from '@aurelia-ls/aot-vite';

export default defineConfig({
  plugins: aureliaAot({
    provider: new SemanticAotArtifactProvider(),
    conventions: { include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true },
    compilationMode: 'strict',
    runtimeConfiguration: 'require-replaceable',
  }),
  build: { sourcemap: true },
});
```

Strict template compilation and replacement of runtime configuration are
separate guarantees. Omit `runtimeConfiguration` to retain the application's
configuration; that is not compiler removal. Explicit
`compilationMode: 'compatible'` allows a narrowly identified unsupported hook to keep the **whole
application** on JIT. It is not a catch-all on failed artifacts. See the
[provider's scope](../aot/README.md) for admission boundaries. Source maps
and optional build receipts contain authored code or local paths; keep evidence
separate from what you choose to deploy.

## Editing an application

Use the **same configuration** above, with one preset per Vite process:

| From the application root | What happens |
|---|---|
| `npx vite` | Development client. Structural or script edits reload the application. Fix an analysis error to recover. |
| `npx vite build --watch` | Rebuild disk output on edits. Wait for a successful build before consuming it. |
| `npx vite build` then `npx vite preview` | Serve the previous production output, not the current source. |

Use the normal Vite watcher; restart the process after changing packages or the
toolchain. The ordinary CSS and independent self-accepting JS paths stay with
Vite. For an eligible external root, change just the literal text in a top-level
`<h1 id="heading">Hello</h1>` to preserve the mounted instance. Changing the
id or inserting a nested tag instead reloads. See [eligibility](README.md#watch-and-development).
Do not expose a development server or its source maps as public production output.

If a convention component needs a runtime-only capability such as an executable
bindable setter, keep the same provider and conventions but replace the two
profile options with:

```js
compilationMode: 'hybrid',
runtimeTemplates: ['src/runtime-panel.html'],
runtimeConfiguration: 'preserve',
```

The file is exact and project-relative. The real template compiler and
expression parser stay in the application. This does not localize arbitrary
hooks or turn analysis errors into JIT fallback.

For the installed rehearsal, run these checks **from the repository root**
with the external consumer path from the retained JSON result (not the kit
directory). They create isolated applications under the installation and
exercise actual Vite servers and Chromium:

```powershell
node packages/aot-assurance/scripts/check-development.mjs $consumer
node packages/aot-assurance/scripts/check-hybrid-development.mjs $consumer
```

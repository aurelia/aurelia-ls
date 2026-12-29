import { join } from 'node:path';

// The laboratory and the extension must start from the same uninstrumented server.
export function bundleOptions(packageDir, distDir, minify) {
  /** @type {import('esbuild').BuildOptions} */
  const commonOptions = {
    bundle: true,
    platform: "node",
    target: "node18",
    format: "cjs", // VS Code extensions must be CJS
    banner: {
      js: 'const { pathToFileURL: __aureliaPathToFileURL } = require("url"); const import_meta_url = __aureliaPathToFileURL(__filename).href;',
    },
    define: {
      "import.meta.url": "import_meta_url",
    },
    sourcemap: true,
    minify,
    logLevel: "info",
  };

  // Extension bundle - use .cjs to avoid ESM/CJS conflict with "type": "module"
  const extensionOptions = {
    ...commonOptions,
    entryPoints: [join(packageDir, "out/extension.js")],
    outfile: join(distDir, "extension.cjs"),
    external: ["vscode"],
  };

  // The local preview runs in its own Node Worker, not in the extension
  // host or the server. Resolve the same installed TypeScript as the server.
  const previewOptions = {
    ...commonOptions,
    entryPoints: [join(packageDir, "../language-server/out/local-preview-worker.js")],
    outfile: join(distDir, "preview.cjs"),
    external: ["typescript"],
  };

  // Language server bundle - use .cjs to avoid ESM/CJS conflict
  // TypeScript must be external so it can resolve its lib.d.ts files at runtime
  const serverOptions = {
    ...commonOptions,
    entryPoints: [join(packageDir, "../language-server/out/main.js")],
    outfile: join(distDir, "server/main.cjs"),
    // The CSS service's Node main loads its UMD dependencies through a require wrapper.
    // Its ESM distribution exposes those same dependencies statically to the bundled Worker.
    alias: {
      "vscode-css-languageservice": join(packageDir, "../language-server/node_modules/vscode-css-languageservice/lib/esm/cssLanguageService.js"),
    },
    external: ["typescript"],
  };
  return { extensionOptions, previewOptions, serverOptions };
}

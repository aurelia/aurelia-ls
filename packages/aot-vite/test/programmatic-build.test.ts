import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, createServer, preview, type Rollup } from "vite";
import { describe, expect, it, vi } from "vitest";
import {
  aureliaAot,
  type AotBuildReceipt,
  type AotSourceTransformArtifact,
  type AotTemplateArtifact,
  type AotVirtualModuleArtifact,
} from "../src/index.js";

describe("aureliaAot programmatic Vite 8 build", () => {
  it("refreshes manual clients with HMR off, guards the real HTML and releases the preset on close", async () => {
    const root = await mkdtemp(join(tmpdir(), "aot-manual-"));
    const html = join(root, "view.html");
    const close = vi.fn();
    const observed = new Set<string>();
    const plugins = aureliaAot({
      conventions: { enableConventions: false },
      provider: { async openBuild(request) {
        expect(request.development).toBe(true);
        const text = await readFile(html, "utf8");
        request.onWatchFile?.(html);
        return { close, async artifactFor({ sourcePath }) {
          observed.add(sourcePath);
          return { sourcePath, code: `export default ${JSON.stringify(text)};`, map: null, digest: text };
        } };
      } },
    });
    try {
      await writeFile(join(root, "private.html"), "<p>Not a template</p>");
      await writeFile(html, "initial");
      for (const [before, after] of [["initial", "updated"], ["updated", "reverted"]] as const) {
        const server = await createServer({
          root, configFile: false, logLevel: "silent", plugins,
          optimizeDeps: { noDiscovery: true },
          server: { host: "127.0.0.1", port: 0, hmr: false, fs: { deny: ["**/private.html"] } },
        });
        try {
          await server.listen();
          const message = async () => (await server.transformRequest("/view.html?aurelia-aot"))?.code;
          expect(await message()).toContain(before);
          await writeFile(html, after);
          await vi.waitFor(async () => expect(await message()).toContain(after), { timeout: 5000 });
          await expect(server.transformRequest("/private.$au.ts")).rejects.toThrow(/No runtime template/);
          await expect(server.transformRequest("/private.html?aurelia-aot")).rejects.toThrow(/allowed project HTML/);
          expect([...observed]).toEqual([html.replaceAll("\\", "/")]);
        } finally {
          await server.close();
        }
      }
      expect(close).toHaveBeenCalledTimes(4);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("previews the last successful output without opening the compiler", async () => {
    const root = await mkdtemp(join(tmpdir(), "aot-preview-"));
    const openBuild = vi.fn(async (): Promise<never> => { throw new Error("No compilation during preview"); });
    try {
      await mkdir(join(root, "dist"));
      await writeFile(join(root, "dist/index.html"), "<p>published</p>");
      await writeFile(join(root, "index.html"), "<p>not built</p>");
      const server = await preview({
        root, configFile: false, logLevel: "silent",
        preview: { host: "127.0.0.1", port: 0 },
        plugins: aureliaAot({ provider: { openBuild } }),
      });
      try {
        const address = server.httpServer.address();
        if (typeof address !== "object" || address == null) throw new Error("Preview server did not listen");
        const response = await fetch(`http://127.0.0.1:${address.port}/`);
        expect(await response.text()).toBe("<p>published</p>");
        expect(openBuild).not.toHaveBeenCalled();
      } finally {
        await server.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves runtime templates through the real official HTML loader", async () => {
    const root = fileURLToPath(new URL('./fixtures/programmatic', import.meta.url));
    const loc = { file: fileURLToPath(new URL('./fixtures/programmatic/src/main.js', import.meta.url)), line: 3, column: 3 };
    const warnings: unknown[] = [];
    const artifactFor = vi.fn(async (): Promise<AotTemplateArtifact> => {
      throw new Error('A preserved template must never request an AOT artifact.');
    });
    const result = await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [aureliaAot({
        compilationMode: 'compatible',
        conventions: { include: '**/*.{ts,js,html}' },
        provider: { async openBuild() {
          return {
            artifactFor, templateDispositionFor: () => 'runtime' as const,
            advisories: [{
              code: 'AOT_APPLICATION_JIT_FALLBACK', message: 'Preserve the application compiler.',
              sourcePath: fileURLToPath(new URL('./fixtures/programmatic/src/app.html', import.meta.url)), loc,
            }],
          };
        } },
      })],
      build: {
        write: false,
        minify: false,
        rolldownOptions: {
          input: fileURLToPath(new URL('./fixtures/programmatic/src/main.js', import.meta.url)),
          external: ['@aurelia/runtime-html'],
          onwarn(warning) { warnings.push(warning); },
        },
      },
    });
    const chunks = buildOutput(result as Rollup.RolldownOutput | Rollup.RolldownOutput[])
      .filter((output) => output.type === 'chunk');
    expect(artifactFor).not.toHaveBeenCalled();
    expect(warnings).toContainEqual(expect.objectContaining({
      message: expect.stringContaining('Preserve the application compiler.'), id: loc.file, loc,
    }));
    expect(chunks.flatMap((chunk) => Object.keys(chunk.modules)))
      .toEqual(expect.arrayContaining([expect.stringMatching(/app\.\$au\.ts$/u)]));
    expect(chunks.map((chunk) => chunk.code).join('\n')).toContain('${message}');
  });

  it("withdraws a one-shot output changed after compilation and publishes only a fresh retry", async () => {
    const root = await mkdtemp(join(tmpdir(), "aot-publication-"));
    const input = join(root, "main.js");
    const template = join(root, "panel.html");
    const output = join(root, "dist", "entry.js");
    const onReceipt = vi.fn();
    let current: string | undefined;
    const captured: string[] = [];
    const publish = (changeDuringRender: boolean) => build({
      root, configFile: false, logLevel: "silent",
      plugins: [
        ...aureliaAot({
          conventions: { enableConventions: false },
          provider: { async openBuild() {
            const text = await readFile(template, "utf8");
            current = text;
            return {
              close() { current = undefined; },
              async artifactFor({ sourcePath }) {
                captured.push(text);
                return { sourcePath, code: `export default ${JSON.stringify(text)};`, digest: text, map: null };
              },
              staleCompilerInput: () => readFileSync(template, "utf8") === text ? undefined : template,
            };
          } },
          receipt: { fileName: false, onReceipt },
        }),
        {
          name: "change-after-template-load",
          async renderStart() {
            if (changeDuringRender) await writeFile(template, "after!");
          },
        },
      ],
      build: { minify: false, rolldownOptions: { input, output: { entryFileNames: "entry.js" } } },
    });
    try {
      await writeFile(input, 'import text from "./panel.html?aurelia-aot"; console.log(text);');
      await writeFile(template, "before");
      await expect(publish(true)).rejects.toThrow(/panel\.html.*changed during compilation/u);
      expect(captured).toEqual(["before"]);
      expect(current).toBeUndefined();
      expect(onReceipt).not.toHaveBeenCalled();
      await expect(readFile(output)).rejects.toMatchObject({ code: "ENOENT" });

      await publish(false);
      expect(captured).toEqual(["before", "after!"]);
      // The successful session remains the source of provider.evidence() after build().
      expect(current).toBe("after!");
      expect(onReceipt).toHaveBeenCalledTimes(1);
      const bundle = await readFile(output, "utf8");
      expect(bundle).toContain("after!");
      expect(bundle).not.toContain("before");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the provider cause visible in a failed production load", async () => {
    const root = fileURLToPath(new URL('./fixtures/programmatic', import.meta.url));
    await expect(build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [aureliaAot({
        conventions: { include: '**/*.{ts,js,html}' },
        provider: { async openBuild() {
          return { async artifactFor() { throw new Error('The admitted payload is stale.'); } };
        } },
      })],
      build: {
        write: false,
        rolldownOptions: { input: fileURLToPath(new URL('./fixtures/programmatic/src/main.js', import.meta.url)) },
      },
    })).rejects.toThrow(/artifact production failed.*app\.html.*admitted payload is stale/u);
  });

  it("requires a callback when receipt file emission is disabled", () => {
    expect(() => aureliaAot({
      provider: { openBuild: vi.fn() },
      receipt: { fileName: false },
    })).toThrow(/receipt\.fileName.*false.*receipt\.onReceipt/u);
  });

  it("propagates a rejected private receipt and closes the session", async () => {
    const root = fileURLToPath(new URL("./fixtures/programmatic", import.meta.url));
    const close = vi.fn();
    await expect(build({
      root, configFile: false, logLevel: "silent",
      plugins: aureliaAot({
        conventions: { include: "**/*.{ts,js,html}" },
        provider: { async openBuild() {
          return { close, async artifactFor({ sourcePath }) {
            return { sourcePath, code: "export default { name: 'compiled' };", digest: "proof", map: null };
          } };
        } },
        receipt: { fileName: false, async onReceipt() { throw new Error("Private audit failed"); } },
      }),
      build: { write: false, rolldownOptions: { input: join(root, "src/main.js") } },
    })).rejects.toThrow(/Private audit failed/u);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, "proof/build.json", false] as const)("builds the official convention rewrite with receipt fileName %s", async (fileName) => {
    const root = fileURLToPath(new URL("./fixtures/programmatic", import.meta.url));
    const transformSource = vi.fn(async ({ sourcePath, code }): Promise<AotSourceTransformArtifact | null> => {
      if (!/[\\/]main\.js$/u.test(sourcePath)) {
        return null;
      }
      return {
        sourcePath,
        code: [
          "import { applyProof as __applyAotProof } from 'virtual:aurelia-aot/runtime-proof';",
          "import __aotPayload from 'virtual:aurelia-aot/payload/programmatic-proof';",
          "import { AotConfiguration as __aotConfiguration } from 'virtual:aurelia-aot/configuration/programmatic-proof';",
          code,
          "globalThis.__aureliaAotCarrierFixture = __applyAotProof(__aotPayload);",
          "globalThis.__aureliaAotConfigurationFixture = __aotConfiguration;",
        ].join("\n"),
        map: null,
        digest: "programmatic-source-transform",
        runtimeModuleSpecifier: "virtual:aurelia-aot/runtime-proof",
        resources: [{
          resourceKey: "programmatic-resource",
          compilerVariantKey: "programmatic-variant",
          definitionName: "programmatic-carrier-proof",
          carrierKind: "define-call",
          carrierStart: 0,
          carrierEnd: 0,
          payloadDigest: "programmatic-payload",
          payloadSpecifier: "virtual:aurelia-aot/payload/programmatic-proof",
        }],
        configurations: [{
          valueStart: 0,
          valueEnd: 1,
          moduleSpecifier: "virtual:aurelia-aot/configuration/programmatic-proof",
          expectedDigest: "programmatic-configuration",
          exportName: "AotConfiguration",
          localName: "__aotConfiguration",
        }],
        browserFacades: [],
      };
    });
    const virtualModuleFor = vi.fn(async ({ specifier }): Promise<AotVirtualModuleArtifact | null> => {
      switch (specifier) {
        case "virtual:aurelia-aot/runtime-proof":
          return {
            specifier,
            code: "export const applyProof = value => `carrier-neutral:${value}`;",
            map: null,
            digest: "programmatic-runtime",
          };
        case "virtual:aurelia-aot/payload/programmatic-proof":
          return {
            specifier,
            code: "export default 'programmatic-payload';",
            map: null,
            digest: "programmatic-payload",
          };
        case "virtual:aurelia-aot/configuration/programmatic-proof":
          return {
            specifier,
            code: "export const AotConfiguration = 'build-specific-configuration';",
            map: null,
            digest: "programmatic-configuration",
          };
        default:
          return null;
      }
    });
    const openBuild = vi.fn(async () => ({
      artifactFor: vi.fn(async ({ sourcePath }): Promise<AotTemplateArtifact> => ({
        sourcePath,
        code: [
          "export default {",
          "name: 'aot-vite-programmatic-proof',",
          "template: '<template></template>',",
          "dependencies: [], bindables: {}, instructions: []",
          "};",
        ].join(""),
        map: null,
        digest: "programmatic-proof",
      })),
      transformSource,
      virtualModuleFor,
    }));
    const onReceipt = vi.fn<(value: AotBuildReceipt) => void>();

    const result = await build({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [aureliaAot({
        // The official filter is cwd-relative. Programmatic fixture roots must
        // therefore make their intended source set explicit.
        conventions: { include: "**/*.{ts,js,html}" },
        provider: { openBuild },
        receipt: { fileName, onReceipt },
      })],
      build: {
        write: false,
        sourcemap: true,
        rolldownOptions: {
          input: fileURLToPath(new URL("./fixtures/programmatic/src/main.js", import.meta.url)),
        },
      },
    });

    const output = buildOutput(result as Rollup.RolldownOutput | Rollup.RolldownOutput[]);
    const chunk = output.find((candidate) => candidate.type === "chunk");
    expect(openBuild).toHaveBeenCalledTimes(1);
    expect(openBuild).toHaveBeenCalledWith(expect.objectContaining({
      conventionTransformAdmission: {
        providerModuleSpecifier: "@aurelia-ls/aot-vite",
        patternResolutionBase: process.cwd(),
        include: ["**/*.{ts,js,html}"],
        exclude: [],
      },
    }));
    expect(chunk?.code).toContain("aot-vite-programmatic-proof");
    expect(chunk?.code).toContain("carrier-neutral:");
    expect(chunk?.code).toContain("build-specific-configuration");
    expect(transformSource).toHaveBeenCalledWith(expect.objectContaining({
      sourcePath: expect.stringMatching(/main\.js$/u),
    }));
    expect(virtualModuleFor).toHaveBeenCalledTimes(3);
    expect(onReceipt).toHaveBeenCalledTimes(1);
    const receipt = onReceipt.mock.calls[0]?.[0];
    expect(receipt?.version).toBe(1);
    const assets = output.filter(file => file.type === "asset" && !file.fileName.endsWith(".map"));
    expect(assets).toMatchObject(fileName === false ? [] : [{
      fileName: fileName ?? "aurelia-aot-receipt.json",
      source: `${JSON.stringify(receipt, null, 2)}\n`,
    }]);
    expect(receipt?.artifacts).toHaveLength(2);
    expect(receipt?.artifacts).toContainEqual(expect.objectContaining({
      digest: "programmatic-proof",
      sourcePath: expect.stringMatching(/app\.html$/),
    }));
    expect(receipt?.artifacts).toContainEqual(expect.objectContaining({
      digest: "programmatic-payload",
      sourcePath: expect.stringMatching(/main\.js$/),
      compilerVariantKey: "programmatic-variant",
      resourceKey: "programmatic-resource",
    }));
    expect(receipt?.chunks[0]?.modules).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: expect.stringMatching(/app\.html\?aurelia-aot$/),
        renderedExports: ["default"],
      }),
      expect.objectContaining({
        id: expect.stringContaining("virtual:aurelia-aot/payload/programmatic-proof"),
        renderedExports: ["default"],
      }),
      expect.objectContaining({
        id: expect.stringContaining("virtual:aurelia-aot/configuration/programmatic-proof"),
        renderedExports: ["AotConfiguration"],
      }),
    ]));
  });
});

function buildOutput(result: Rollup.RolldownOutput | Rollup.RolldownOutput[]): Rollup.OutputBundle[keyof Rollup.OutputBundle][] {
  const outputs = Array.isArray(result) ? result : [result];
  return outputs.flatMap((output) => output.output);
}

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AureliaPluginOptions } from "@aurelia/vite-plugin";
import type { Plugin, ResolvedConfig } from "vite";
import { beforeEach, describe, expect, it, vi } from "vitest";

const official = vi.hoisted(() => ({
  options: undefined as AureliaPluginOptions | undefined,
}));

vi.mock("@aurelia/vite-plugin", () => ({
  default: (options: AureliaPluginOptions): Plugin[] => {
    official.options = options;
    return [
      { name: "official:aurelia-conventions" },
      { name: "official:aurelia-decorators" },
    ];
  },
}));

import {
  AOT_RECEIPT_FILE,
  aureliaAot,
  isAotTemplateId,
  sourcePathFromAotTemplateId,
  toAotTemplateSpecifier,
  type AotArtifactProvider,
  type AotBuildRequest,
  type AotBuildReceipt,
  type AotSourceTransformArtifact,
  type AotTemplateArtifact,
  type AotVirtualModuleArtifact,
} from "../src/index.js";

describe("aureliaAot Vite preset", () => {
  beforeEach(() => {
    official.options = undefined;
  });

  it("owns official convention ordering and reserves the AOT import query", () => {
    const preset = aureliaAot({ provider: artifactProvider() });

    expect(preset.map((plugin) => plugin.name)).toEqual([
      "aurelia-aot:guard",
      "aurelia-aot:sources",
      "official:aurelia-conventions",
      "official:aurelia-decorators",
      "aurelia-aot:artifacts",
    ]);
    expect(official.options?.pre).toBe(true);
    expect(official.options?.useDev).toBe(false);
    expect(official.options?.hmr).toBe(false);
    expect(official.options?.transformHtmlImportSpecifier?.("./app.html")).toBe(
      "./app.html?aurelia-aot",
    );
  });

  it("rejects malformed JavaScript profiles before any build", () => {
    const hybrid = { compilationMode: "hybrid", runtimeTemplates: ["src/card.html"] };
    for (const [options, expected] of [
      [{ compilationMode: "jit" }, /compilationMode/],
      [{ runtimeConfiguration: "preserv" }, /runtimeConfiguration/],
      [{ compilerTarget: "2.0.0" }, /compilerTarget/],
      [{ compilationMode: null }, /compilationMode/],
      [{ runtimeTemplates: [] }, /hybrid/],
      [{ ...hybrid, runtimeTemplates: null }, /runtimeTemplates/],
      [{ ...hybrid, runtimeTemplates: new Array(1) }, /runtimeTemplates/],
      [{ ...hybrid, runtimeConfiguration: "require-replaceable" }, /preserve/],
      [{ ...hybrid, conventions: { defaultShadowOptions: { mode: "open" } } }, /defaultShadowOptions/],
      [{ provider: {} }, /openBuild/],
    ] as const) {
      expect(() => aureliaAot({ provider: artifactProvider(), ...options } as never)).toThrow(expected);
    }
  });

  it("treats only dedicated, in-project Vite output trees as generated inputs", async () => {
    const root = resolve(tmpdir(), "application");
    async function captured(options: object) {
      const openBuild = vi.fn(async (_input: AotBuildRequest) => ({
        artifactFor: async () => artifact("panel.html", "panel"),
      }));
      const preset = aureliaAot({ provider: { openBuild } });
      await invoke(requiredPlugin(preset, "aurelia-aot:guard"), "configResolved", undefined, resolvedConfig());
      const context = pluginContext();
      Object.assign(context.environment.config, { root });
      Object.assign(context.environment.config.build, { outDir: "shipping", ...options });
      await invoke(requiredPlugin(preset, "aurelia-aot:guard"), "buildStart", context);
      return openBuild.mock.calls[0]![0];
    }
    expect((await captured({})).outputDirectories).toEqual([resolve(root, "shipping")]);
    expect((await captured({ outDir: "src/generated" })).outputDirectories).toEqual([resolve(root, "src/generated")]);
    const output = [{ dir: "client" }, { dir: resolve(root, "client") }, {}];
    expect((await captured({ rolldownOptions: { output } })).outputDirectories)
      .toEqual([resolve(root, "client"), resolve(root, "shipping")]);
    for (const options of [
      { outDir: "." }, { outDir: ".." }, { outDir: "../application-copy" }, { write: false },
      { emptyOutDir: false }, { rolldownOptions: { output: { dir: "../another" } } },
    ]) {
      expect((await captured(options)).outputDirectories).toBeUndefined();
    }
  });

  it("starts one build session and loads every marked template through it", async () => {
    const openBuild = vi.fn(async () => ({
      artifactFor: vi.fn(async ({ sourcePath }) => artifact(sourcePath, "digest-1")),
    }));
    const preset = aureliaAot({ provider: { openBuild } });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const loader = requiredPlugin(preset, "aurelia-aot:artifacts");
    const context = pluginContext();

    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);
    const resolved = await invoke(loader, "resolveId", context, "./app.html?aurelia-aot", "/app/main.ts", {
      attributes: {},
      isEntry: false,
    });
    const loaded = await invoke(loader, "load", context, "C:/app/app.html?aurelia-aot", {});

    expect(openBuild).toHaveBeenCalledTimes(1);
    expect(openBuild).toHaveBeenCalledWith({
      root: "C:/app",
      mode: "production",
      environmentName: "client",
      sourcemap: true,
      runtimeConfiguration: "preserve",
      conventionTransformAdmission: {
        providerModuleSpecifier: "@aurelia-ls/aot-vite",
        patternResolutionBase: process.cwd(),
        include: ["src/**/*.{ts,js,html}"],
        exclude: [],
      },
    });
    expect(context.resolve).toHaveBeenCalledWith("./app.html", "/app/main.ts", expect.objectContaining({
      skipSelf: true,
    }));
    expect(resolved).toEqual({
      id: "C:/app/app.html?aurelia-aot",
      moduleSideEffects: true,
    });
    expect(loaded).toEqual({ code: "export const template = 1;", map: null });
  });

  it("declares exact convention filter reach and preserves explicit disablement", async () => {
    const includedPattern = /components\/[a-z-]+\.ts$/u;
    const included = [includedPattern];
    const excluded = ["**/*.spec.ts", /generated/u];
    const admittedOpenBuild = vi.fn(async (_request: AotBuildRequest) => ({
      artifactFor: async ({ sourcePath }: { readonly sourcePath: string }) => artifact(sourcePath, "html"),
    }));
    const admitted = aureliaAot({
      provider: { openBuild: admittedOpenBuild },
      conventions: { include: included, exclude: excluded },
    });
    included.push(/added-after-preset/u);
    excluded.push("**/*.late.ts");
    const admittedGuard = requiredPlugin(admitted, "aurelia-aot:guard");
    await invoke(admittedGuard, "configResolved", undefined, resolvedConfig());
    await invoke(admittedGuard, "buildStart", pluginContext());

    expect(admittedOpenBuild).toHaveBeenCalledWith(expect.objectContaining({
      conventionTransformAdmission: {
        providerModuleSpecifier: "@aurelia-ls/aot-vite",
        patternResolutionBase: process.cwd(),
        include: [includedPattern],
        exclude: ["**/*.spec.ts", /generated/u],
      },
    }));
    const admittedRequest = admittedOpenBuild.mock.calls[0]?.[0];
    expect(admittedRequest?.conventionTransformAdmission?.include).not.toBe(included);
    expect(admittedRequest?.conventionTransformAdmission?.exclude).not.toBe(excluded);

    const disabledOpenBuild = vi.fn(async () => ({
      artifactFor: async ({ sourcePath }: { readonly sourcePath: string }) => artifact(sourcePath, "html"),
    }));
    const disabled = aureliaAot({
      provider: { openBuild: disabledOpenBuild },
      conventions: { enableConventions: false },
    });
    const disabledGuard = requiredPlugin(disabled, "aurelia-aot:guard");
    await invoke(disabledGuard, "configResolved", undefined, resolvedConfig());
    await invoke(disabledGuard, "buildStart", pluginContext());

    expect(disabledOpenBuild).toHaveBeenCalledWith(expect.objectContaining({
      conventionTransformAdmission: null,
    }));
  });

  it("routes an explicit compatible disposition through the official JIT template loader", async () => {
    const artifactFor = vi.fn();
    const templateDispositionFor = vi.fn(async () => 'runtime' as const);
    const openBuild = vi.fn(async () => ({ artifactFor, templateDispositionFor }));
    const preset = aureliaAot({ provider: { openBuild }, compilationMode: 'compatible' });
    const loader = requiredPlugin(preset, 'aurelia-aot:artifacts');
    const context = pluginContext();
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'configResolved', undefined, resolvedConfig());
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'buildStart', context);
    const resolved = await invoke(loader, 'resolveId', context, './app.html?aurelia-aot', '/app/main.ts', {});
    expect(resolved).toEqual({ id: 'C:/app/app.$au.ts', moduleSideEffects: true });
    expect(templateDispositionFor).toHaveBeenCalledWith({ sourcePath: 'C:/app/app.html' });
    expect(openBuild).toHaveBeenCalledWith(expect.objectContaining({ compilationMode: 'compatible' }));
    expect(artifactFor).not.toHaveBeenCalled();
    expect(await invoke(loader, 'load', context, 'C:/app/app.$au.ts', {})).toBeNull();
  });

  it("emits provider fallback advice once from the single build-start hook", async () => {
    const advisory = {
      code: 'AOT_RUNTIME_COMPILATION_REQUIRED',
      message: 'The application retains JIT because a compiler hook has unconfined effects.',
      sourcePath: 'C:/app/late-view.html',
    };
    const openBuild = vi.fn(async () => ({ artifactFor: vi.fn(), advisories: [advisory] }));
    const preset = aureliaAot({ compilationMode: 'compatible', provider: { openBuild } });
    const context = { ...pluginContext(), warn: vi.fn() };
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'configResolved', undefined, resolvedConfig());
    const starters = preset.filter(plugin => plugin.buildStart);
    expect(starters.map(plugin => plugin.name)).toEqual(["aurelia-aot:guard"]);
    await invoke(starters[0]!, "buildStart", context);
    expect(openBuild).toHaveBeenCalledTimes(1);
    expect(context.warn).toHaveBeenCalledTimes(1);
    expect(context.warn).toHaveBeenCalledWith(expect.objectContaining({
      code: advisory.code,
      message: advisory.message,
      id: advisory.sourcePath,
    }));
  });

  it("does not emit fallback advice for a session without advisories", async () => {
    const preset = aureliaAot({ provider: artifactProvider() });
    const context = { ...pluginContext(), warn: vi.fn() };
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'configResolved', undefined, resolvedConfig());
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'buildStart', context);
    expect(context.warn).not.toHaveBeenCalled();
  });

  it("does not let providers smuggle runtime dispositions into strict builds", async () => {
    const preset = aureliaAot({ provider: { async openBuild() {
      return { artifactFor: vi.fn(), templateDispositionFor: () => 'runtime' as const };
    } } });
    const loader = requiredPlugin(preset, 'aurelia-aot:artifacts');
    const context = pluginContext();
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'configResolved', undefined, resolvedConfig());
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'buildStart', context);
    await expect(invoke(loader, 'resolveId', context, './app.html?aurelia-aot', '/app/main.ts', {}))
      .rejects.toMatchObject({ code: 'AOT_VITE_SESSION_CONTRACT' });
  });

  it("routes each imported HTML module according to an application-wide runtime disposition", async () => {
    const artifactFor = vi.fn();
    const templateDispositionFor = vi.fn(() => 'runtime' as const);
    const preset = aureliaAot({ compilationMode: 'compatible', provider: { async openBuild() {
      return { artifactFor, templateDispositionFor };
    } } });
    const loader = requiredPlugin(preset, 'aurelia-aot:artifacts');
    const context = pluginContext();
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'configResolved', undefined, resolvedConfig());
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'buildStart', context);
    for (const name of ['app', 'outside-resource-cohort']) {
      expect(await invoke(loader, 'resolveId', context, `./${name}.html?aurelia-aot`, '/app/main.ts', {}))
        .toEqual({ id: `C:/app/${name}.$au.ts`, moduleSideEffects: true });
    }
    expect(templateDispositionFor.mock.calls).toEqual([
      [{ sourcePath: 'C:/app/app.html' }],
      [{ sourcePath: 'C:/app/outside-resource-cohort.html' }],
    ]);
    expect(artifactFor).not.toHaveBeenCalled();
  });

  it("does not silently lose explicit asset processing when RC.2 preserves an application as JIT", async () => {
    const preset = aureliaAot({
      compilationMode: 'compatible',
      conventions: { templateAssets: { onMissing: 'error' } },
      provider: { async openBuild() {
        return { artifactFor: vi.fn(), templateDispositionFor: () => 'runtime' as const };
      } },
    });
    const loader = requiredPlugin(preset, 'aurelia-aot:artifacts');
    const context = pluginContext();
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'configResolved', undefined, resolvedConfig());
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'buildStart', context);
    await expect(invoke(loader, 'resolveId', context, './app.html?aurelia-aot', '/app/main.ts', {}))
      .rejects.toThrow(/RC\.2 JIT loader cannot process templateAssets/);
  });

  it("does not reinterpret a claimed artifact failure as compatible fallback", async () => {
    const cause = new Error('broken emitted artifact');
    const preset = aureliaAot({ compilationMode: 'compatible', provider: { async openBuild() {
      return {
        templateDispositionFor: () => 'compiled' as const,
        artifactFor: async () => { throw cause; },
      };
    } } });
    const loader = requiredPlugin(preset, 'aurelia-aot:artifacts');
    const context = pluginContext();
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'configResolved', undefined, resolvedConfig());
    await invoke(requiredPlugin(preset, 'aurelia-aot:guard'), 'buildStart', context);
    const failure = {
      code: 'AOT_VITE_ARTIFACT_FAILED', id: 'C:/app/app.html', cause,
      message: expect.stringMatching(/app\.html.*broken emitted artifact/u),
    };
    await expect(invoke(loader, 'resolveId', context, './app.html?aurelia-aot', 'C:/app/main.ts', {}))
      .rejects.toMatchObject(failure);
    await expect(invoke(loader, 'load', context, 'C:/app/app.html?aurelia-aot', {}))
      .rejects.toMatchObject(failure);
  });

  it("claims a template bridge payload before its owning source transform", async () => {
    const transformSource = vi.fn(async ({ sourcePath, code }) => sourceTransform(sourcePath, code));
    const virtualModuleFor = vi.fn(async ({ specifier }) => virtualArtifact(specifier));
    const payloadSpecifier = "virtual:aurelia-aot/payload/proof-0";
    const preset = aureliaAot({
      provider: {
        async openBuild() {
          return {
            async artifactFor({ sourcePath }) {
              return {
                sourcePath,
                code: `export { template, template as default } from ${JSON.stringify(payloadSpecifier)};`,
                map: null,
                digest: "bridge-digest",
                payload: {
                  carrierSourcePath: "c:\\app\\component.ts",
                  resourceKey: "resource-0",
                  compilerVariantKey: "variant-0",
                  definitionName: "proof-0",
                  payloadSpecifier,
                  payloadDigest: "payload-digest-0",
                },
              };
            },
            transformSource,
            virtualModuleFor,
          };
        },
      },
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const sources = requiredPlugin(preset, "aurelia-aot:sources");
    const loader = requiredPlugin(preset, "aurelia-aot:artifacts");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);

    await invoke(loader, "load", context, "C:/app/app.html?aurelia-aot", {});
    const resolution = await invoke(
      sources,
      "resolveId",
      context,
      payloadSpecifier,
      "C:/app/app.html?aurelia-aot",
      { attributes: {}, isEntry: false },
    ) as { readonly id: string };
    expect(resolution.id).toBe(`aurelia-aot:${payloadSpecifier}`);
    expect(virtualModuleFor).not.toHaveBeenCalled();

    const payload = await invoke(sources, "load", context, resolution.id, { ssr: false });
    expect(payload).toEqual({
      code: "export default 'compiled-payload';",
      map: expect.objectContaining({ file: "payload.js" }),
    });
    expect(virtualModuleFor).toHaveBeenCalledTimes(1);

    await invoke(
      sources,
      "transform",
      context,
      "export class Component {}",
      "C:/app/component.ts",
      { ssr: false },
    );
    expect(transformSource).toHaveBeenCalledTimes(1);
  });

  it("records a complete definition module as the sole resource realization", async () => {
    let observed: AotBuildReceipt | undefined;
    const transformSource = vi.fn(async () => null);
    const virtualModuleFor = vi.fn(async () => null);
    const preset = aureliaAot({
      provider: {
        async openBuild() {
          return {
            async artifactFor({ sourcePath }) {
              return {
                sourcePath,
                code: "export const name = 'app'; export const needsCompile = false;",
                map: null,
                digest: "complete-definition-digest",
                resource: {
                  carrierSourcePath: "C:\\app\\component.ts",
                  resourceKey: "resource-complete",
                  compilerVariantKey: "variant-complete",
                  definitionName: "app",
                },
                payload: null,
              };
            },
            transformSource,
            virtualModuleFor,
          };
        },
      },
      receipt: {
        onReceipt(value) {
          observed = value;
        },
      },
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const sources = requiredPlugin(preset, "aurelia-aot:sources");
    const loader = requiredPlugin(preset, "aurelia-aot:artifacts");
    const receiptPlugin = requiredPlugin(preset, "aurelia-aot:receipt");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);

    const loaded = await invoke(loader, "load", context, "C:/app/app.html?aurelia-aot", {});
    const transformed = await invoke(
      sources,
      "transform",
      context,
      "export class Component {}",
      "C:/app/component.ts",
      { ssr: false },
    );
    const oldPayload = await invoke(
      sources,
      "resolveId",
      context,
      "virtual:aurelia-aot/payload/variant-complete",
      "C:/app/component.ts",
      { attributes: {}, isEntry: false },
    );
    const applyRuntime = await invoke(
      sources,
      "resolveId",
      context,
      "virtual:aurelia-aot/runtime",
      "C:/app/component.ts",
      { attributes: {}, isEntry: false },
    );
    await invoke(receiptPlugin, "generateBundle", context, {}, {});

    expect(loaded).toEqual({
      code: "export const name = 'app'; export const needsCompile = false;",
      map: null,
    });
    expect(transformed).toBeNull();
    expect(oldPayload).toBeNull();
    expect(applyRuntime).toBeNull();
    expect(virtualModuleFor).not.toHaveBeenCalled();
    expect(observed?.artifacts).toEqual([{
      sourcePath: "C:/app/component.ts",
      virtualId: "C:/app/app.html?aurelia-aot",
      digest: "complete-definition-digest",
      resourceKey: "resource-complete",
      compilerVariantKey: "variant-complete",
      definitionName: "app",
    }]);
  });

  it("forwards an explicit nominated app entry as structural build input", async () => {
    const openBuild = vi.fn(async () => ({
      artifactFor: async ({ sourcePath }: { readonly sourcePath: string }) => artifact(sourcePath, "html"),
    }));
    const nominatedEntry = {
      sourceFilePath: "src/main.ts",
      callable: { kind: "export" as const, name: "start" },
      arguments: [
        { kind: "host-environment" as const, path: "benchmark.host" },
        {
          kind: "array" as const,
          elements: [{ kind: "primitive" as const, value: 10 }],
        },
      ],
    };
    const preset = aureliaAot({
      provider: { openBuild },
      nominatedEntry,
      runtimeConfiguration: "require-replaceable",
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const sources = requiredPlugin(preset, "aurelia-aot:sources");
    const context = pluginContext();

    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);

    expect(openBuild).toHaveBeenCalledWith({
      root: "C:/app",
      mode: "production",
      environmentName: "client",
      sourcemap: true,
      nominatedEntry,
      runtimeConfiguration: "require-replaceable",
      conventionTransformAdmission: {
        providerModuleSpecifier: "@aurelia-ls/aot-vite",
        patternResolutionBase: process.cwd(),
        include: ["src/**/*.{ts,js,html}"],
        exclude: [],
      },
    });
  });

  it("does not transform queried TypeScript and JavaScript module variants", async () => {
    const transformSource = vi.fn(async () => null);
    const preset = aureliaAot({
      provider: {
        async openBuild() {
          return {
            artifactFor: async ({ sourcePath }) => artifact(sourcePath, "html"),
            transformSource,
          };
        },
      },
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const sources = requiredPlugin(preset, "aurelia-aot:sources");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);

    for (const id of ["C:/app/component.ts?raw", "C:/app/component.ts?url", "C:/app/component.js#worker"]) {
      expect(await invoke(sources, "transform", context, "export const value = 1;", id, { ssr: false })).toBeNull();
    }
    await invoke(
      sources,
      "transform",
      context,
      "export const value = 1;",
      "C:/app/component.ts",
      { ssr: false },
    );

    expect(transformSource).toHaveBeenCalledTimes(1);
    expect(transformSource).toHaveBeenCalledWith({
      sourcePath: "C:/app/component.ts",
      code: "export const value = 1;",
    });
  });

  it("transforms authored modules before conventions and strictly owns returned virtual modules", async () => {
    const sourceMap = {
      version: 3,
      file: "C:/app/component.ts",
      sources: ["C:/app/component.ts"],
      sourcesContent: ["export class Component {}"],
      names: [],
      mappings: "AAAA",
    };
    const transformSource = vi.fn(async ({ sourcePath, code }) =>
      sourceTransform(sourcePath, code, sourceMap));
    const virtualModuleFor = vi.fn(async ({ specifier }) => virtualArtifact(specifier));
    const preset = aureliaAot({
      provider: {
        async openBuild() {
          return {
            artifactFor: async ({ sourcePath }) => artifact(sourcePath, "html"),
            transformSource,
            virtualModuleFor,
          };
        },
      },
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const sources = requiredPlugin(preset, "aurelia-aot:sources");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);

    const transformed = await invoke(
      sources,
      "transform",
      context,
      "export class Component {}",
      "C:/app/component.ts",
      { ssr: false },
    );
    const runtimeResolution = await invoke(
      sources,
      "resolveId",
      context,
      "virtual:aurelia-aot/runtime-proof",
      "C:/app/component.ts",
      { attributes: {}, isEntry: false },
    ) as { readonly id: string };
    const payloadResolution = await invoke(
      sources,
      "resolveId",
      context,
      "virtual:aurelia-aot/payload/proof-0",
      "C:/app/component.ts",
      { attributes: {}, isEntry: false },
    ) as { readonly id: string };
    const unclaimed = await invoke(
      sources,
      "resolveId",
      context,
      "virtual:aurelia-aot/not-claimed",
      "C:/app/component.ts",
      { attributes: {}, isEntry: false },
    );
    const runtime = await invoke(sources, "load", context, runtimeResolution.id, { ssr: false });
    const payload = await invoke(sources, "load", context, payloadResolution.id, { ssr: false });

    expect(transformSource).toHaveBeenCalledWith({
      sourcePath: "C:/app/component.ts",
      code: "export class Component {}",
    });
    expect(transformed).toEqual({
      code: expect.stringContaining("virtual:aurelia-aot/payload/proof-0"),
      map: sourceMap,
    });
    expect(runtimeResolution.id).toBe("\0aurelia-aot:virtual:aurelia-aot/runtime-proof");
    expect(payloadResolution.id).toBe("aurelia-aot:virtual:aurelia-aot/payload/proof-0");
    expect(unclaimed).toBeNull();
    expect(runtime).toEqual({ code: "export const apply = value => value;", map: null });
    expect(payload).toEqual({
      code: "export default 'compiled-payload';",
      map: expect.objectContaining({ file: "payload.js" }),
    });
    expect(virtualModuleFor).toHaveBeenCalledTimes(2);
  });

  it("claims configuration modules directly from transformed-source evidence and enforces their digest", async () => {
    const transformSource = vi.fn(async ({ sourcePath, code }) => configurationSourceTransform(sourcePath, code));
    const virtualModuleFor = vi.fn(async ({ specifier }) => ({
      specifier,
      code: "export const AotConfiguration = {};",
      map: null,
      digest: "configuration-digest",
    }));
    const preset = aureliaAot({
      provider: {
        async openBuild() {
          return {
            artifactFor: async ({ sourcePath }) => artifact(sourcePath, "html"),
            transformSource,
            virtualModuleFor,
          };
        },
      },
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const sources = requiredPlugin(preset, "aurelia-aot:sources");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);
    await invoke(sources, "transform", context, "bootstrap(StandardConfiguration);", "C:/app/main.ts", { ssr: false });

    const resolution = await invoke(
      sources,
      "resolveId",
      context,
      "virtual:aurelia-aot/configuration/proof",
      "C:/app/main.ts",
      { attributes: {}, isEntry: false },
    ) as { readonly id: string };
    expect(resolution.id).toBe("\0aurelia-aot:virtual:aurelia-aot/configuration/proof");
    expect(await invoke(sources, "load", context, resolution.id, { ssr: false })).toEqual({
      code: "export const AotConfiguration = {};",
      map: null,
    });
    expect(virtualModuleFor).toHaveBeenCalledWith({
      specifier: "virtual:aurelia-aot/configuration/proof",
    });

    virtualModuleFor.mockResolvedValueOnce({
      specifier: "virtual:aurelia-aot/configuration/proof",
      code: "export const AotConfiguration = {};",
      map: null,
      digest: "stale-configuration-digest",
    });
    await expect(invoke(sources, "load", context, resolution.id, { ssr: false }))
      .rejects.toMatchObject({ code: "AOT_VITE_INVALID_ARTIFACT" });
  });

  it("claims a generated browser facade from its configuration module", async () => {
    const transformSource = vi.fn(async ({ sourcePath, code }) => browserFacadeSourceTransform(sourcePath, code));
    const virtualModuleFor = vi.fn(async ({ specifier }) => ({
      specifier,
      code: "export class AotBrowserAurelia {}",
      map: null,
      digest: "configuration-digest",
    }));
    const preset = aureliaAot({
      provider: {
        async openBuild() {
          return {
            artifactFor: async ({ sourcePath }) => artifact(sourcePath, "html"),
            transformSource,
            virtualModuleFor,
          };
        },
      },
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const sources = requiredPlugin(preset, "aurelia-aot:sources");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);
    const transformed = await invoke(
      sources,
      "transform",
      context,
      "Aurelia.app(App);",
      "C:/app/main.ts",
      { ssr: false },
    ) as { readonly code: string };

    expect(transformed.code).toContain("__aotBrowserFacade.app(App)");
    const resolution = await invoke(
      sources,
      "resolveId",
      context,
      "virtual:aurelia-aot/configuration/proof",
      "C:/app/main.ts",
      { attributes: {}, isEntry: false },
    ) as { readonly id: string };
    expect(await invoke(sources, "load", context, resolution.id, { ssr: false })).toEqual({
      code: "export class AotBrowserAurelia {}",
      map: null,
    });
  });

  it("fails closed when a transformed source has no virtual-module session port", async () => {
    const preset = aureliaAot({
      provider: {
        async openBuild() {
          return {
            artifactFor: async ({ sourcePath }) => artifact(sourcePath, "html"),
            transformSource: async ({ sourcePath, code }) => sourceTransform(sourcePath, code),
          };
        },
      },
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const sources = requiredPlugin(preset, "aurelia-aot:sources");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);

    await expect(invoke(
      sources,
      "transform",
      context,
      "export class Component {}",
      "C:/app/component.ts",
      { ssr: false },
    )).rejects.toMatchObject({
      code: "AOT_VITE_SESSION_CONTRACT",
      sourcePath: "C:/app/component.ts",
    });
  });

  it("fails closed when a claimed artifact cannot be produced", async () => {
    const provider: AotArtifactProvider = {
      async openBuild() {
        return {
          async artifactFor() {
            throw new Error("semantic closure unavailable");
          },
        };
      },
    };
    const preset = aureliaAot({ provider });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const loader = requiredPlugin(preset, "aurelia-aot:artifacts");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);

    await expect(
      invoke(loader, "load", context, "C:/app/app.html?aurelia-aot", {}),
    ).rejects.toMatchObject({
      code: "AOT_VITE_ARTIFACT_FAILED",
      sourcePath: "C:/app/app.html",
      cause: expect.objectContaining({ message: "semantic closure unavailable" }),
    });
  });

  it("rejects artifacts that abandon the requested source authority", async () => {
    const preset = aureliaAot({
      provider: artifactProvider(() => artifact("C:/other/app.html", "wrong-source")),
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const loader = requiredPlugin(preset, "aurelia-aot:artifacts");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);

    await expect(
      invoke(loader, "load", context, "C:/app/app.html?aurelia-aot", {}),
    ).rejects.toMatchObject({
      code: "AOT_VITE_SOURCE_AUTHORITY",
      sourcePath: "C:/app/app.html",
    });
  });

  it("checks converging template imports in either order without rejecting repeat resolutions or new builds", async () => {
    const owner = "C:/app/component.ts";
    const preset = aureliaAot({ provider: { async openBuild() {
      return {
        templateDispositionFor: () => "compiled" as const,
        async artifactFor({ sourcePath }) {
          return {
            ...artifact(sourcePath, "bridge"),
            payload: {
              carrierSourcePath: owner, resourceKey: "resource-0", compilerVariantKey: "variant-0",
              definitionName: "proof-0", payloadSpecifier: "virtual:aurelia-aot/payload/proof-0", payloadDigest: "digest",
            },
          };
        },
      };
    } } });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const loader = requiredPlugin(preset, "aurelia-aot:artifacts");
    const context = pluginContext();
    const id = "C:/app/app.html";
    context.resolve.mockResolvedValue({ id, external: false, moduleSideEffects: true });
    const request = (source: string) => invoke(loader, "resolveId", context, toAotTemplateSpecifier(source), owner, {});
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    for (const [first, second] of [["./app.html", id], [id, "./app.html"]] as const) {
      await invoke(guard, "buildStart", context);
      for (let i = 0; i < 2; i++) await expect(request(first)).resolves.toMatchObject({ id: toAotTemplateSpecifier(id) });
      await expect(request(second)).rejects.toMatchObject({
        code: "AOT_VITE_SESSION_CONTRACT", sourcePath: id, message: expect.stringMatching(/component\.ts.*app\.html.*\?raw/),
      });
      await invoke(guard, "buildEnd", context, new Error("refused"));
    }
  });

  it("rejects a template bridge that claims a non-virtual payload", async () => {
    const preset = aureliaAot({
      provider: artifactProvider((sourcePath) => ({
        ...artifact(sourcePath, "bridge"),
        payload: {
          carrierSourcePath: "C:/app/component.ts",
          resourceKey: "resource-0",
          compilerVariantKey: "variant-0",
          definitionName: "proof-0",
          payloadSpecifier: "./payload.js",
          payloadDigest: "payload-digest-0",
        },
      })),
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const loader = requiredPlugin(preset, "aurelia-aot:artifacts");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);

    await expect(
      invoke(loader, "load", context, "C:/app/app.html?aurelia-aot", {}),
    ).rejects.toMatchObject({
      code: "AOT_VITE_INVALID_ARTIFACT",
      sourcePath: "C:/app/app.html",
    });
  });

  it("rejects a template artifact that claims both direct and virtual resource ownership", async () => {
    const preset = aureliaAot({
      provider: artifactProvider((sourcePath) => ({
        ...artifact(sourcePath, "conflicting-resource-wire"),
        resource: {
          carrierSourcePath: "C:/app/component.ts",
          resourceKey: "resource-0",
          compilerVariantKey: "variant-0",
          definitionName: "proof-0",
        },
        payload: {
          carrierSourcePath: "C:/app/component.ts",
          resourceKey: "resource-0",
          compilerVariantKey: "variant-0",
          definitionName: "proof-0",
          payloadSpecifier: "virtual:aurelia-aot/payload/proof-0",
          payloadDigest: "payload-digest-0",
        },
      })),
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const loader = requiredPlugin(preset, "aurelia-aot:artifacts");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);

    await expect(
      invoke(loader, "load", context, "C:/app/app.html?aurelia-aot", {}),
    ).rejects.toMatchObject({
      code: "AOT_VITE_INVALID_ARTIFACT",
      sourcePath: "C:/app/app.html",
      message: expect.stringContaining("both a complete resource identity and a template payload claim"),
    });
  });

  it("emits a deterministic receipt from the graph and rendered chunk modules", async () => {
    let observed: AotBuildReceipt | undefined;
    const preset = aureliaAot({
      provider: artifactProvider(),
      receipt: {
        onReceipt(receipt) {
          observed = receipt;
        },
      },
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const loader = requiredPlugin(preset, "aurelia-aot:artifacts");
    const receiptPlugin = requiredPlugin(preset, "aurelia-aot:receipt");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);
    await invoke(loader, "load", context, "C:/app/app.html?aurelia-aot", {});

    await invoke(receiptPlugin, "generateBundle", context, {}, {
      "assets/app.js": {
        type: "chunk",
        fileName: "assets/app.js",
        name: "app",
        code: "",
        map: null,
        sourcemapFileName: null,
        preliminaryFileName: "assets/app.js",
        imports: ["assets/vendor.js"],
        dynamicImports: [],
        implicitlyLoadedBefore: [],
        importedBindings: {},
        referencedFiles: [],
        exports: [],
        facadeModuleId: "C:/app/main.ts",
        isDynamicEntry: false,
        isEntry: true,
        isImplicitEntry: false,
        moduleIds: ["C:/app/app.html?aurelia-aot"],
        modules: {
          "C:/app/app.html?aurelia-aot": {
            code: null,
            renderedExports: ["template"],
            renderedLength: 38,
          },
        },
        viteMetadata: undefined,
      },
    });

    expect(context.emitFile).toHaveBeenCalledTimes(1);
    const emitted = context.emitFile.mock.calls[0]?.[0];
    expect(emitted?.fileName).toBe(AOT_RECEIPT_FILE);
    const receipt = JSON.parse(String(emitted?.source)) as AotBuildReceipt;
    expect(receipt.artifacts).toEqual([{
      sourcePath: "C:/app/app.html",
      virtualId: "C:/app/app.html?aurelia-aot",
      digest: "digest",
    }]);
    expect(receipt.graph[0]).toMatchObject({
      id: "C:/app/app.html?aurelia-aot",
      importedIds: ["C:/app/dependency.ts"],
    });
    expect(receipt.chunks[0]?.modules[0]).toEqual({
      id: "C:/app/app.html?aurelia-aot",
      renderedLength: 38,
      renderedExports: ["template"],
    });
    expect(observed).toEqual(receipt);
  });

  it("records multiple transformed resources from one authored module by resource identity", async () => {
    let observed: AotBuildReceipt | undefined;
    const preset = aureliaAot({
      provider: {
        async openBuild() {
          return {
            artifactFor: async ({ sourcePath }) => artifact(sourcePath, "html"),
            transformSource: async ({ sourcePath, code }) => sourceTransform(sourcePath, code, null, 2),
            virtualModuleFor: async ({ specifier }) => virtualArtifact(specifier),
          };
        },
      },
      receipt: {
        onReceipt(value) {
          observed = value;
        },
      },
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const sources = requiredPlugin(preset, "aurelia-aot:sources");
    const receiptPlugin = requiredPlugin(preset, "aurelia-aot:receipt");
    const context = pluginContext();
    await invoke(guard, "configResolved", undefined, resolvedConfig());
    await invoke(guard, "buildStart", context);
    await invoke(
      sources,
      "transform",
      context,
      "export class Component {}",
      "C:/app/component.ts",
      { ssr: false },
    );
    await invoke(receiptPlugin, "generateBundle", context, {}, {});

    expect(observed?.artifacts).toEqual([
      {
        sourcePath: "C:/app/component.ts",
        virtualId: "aurelia-aot:virtual:aurelia-aot/payload/proof-0",
        digest: "payload-digest-0",
        resourceKey: "resource-0",
        compilerVariantKey: "variant-0",
        definitionName: "proof-0",
      },
      {
        sourcePath: "C:/app/component.ts",
        virtualId: "aurelia-aot:virtual:aurelia-aot/payload/proof-1",
        digest: "payload-digest-1",
        resourceKey: "resource-1",
        compilerVariantKey: "variant-1",
        definitionName: "proof-1",
      },
    ]);
  });

  it("withdraws a development generation exactly once on replacement, stale input and close", async () => {
    const root = resolve(tmpdir(), "application");
    const file = join(root, "src/app.html");
    const closed: number[] = [];
    const requests: AotBuildRequest[] = [];
    const preset = aureliaAot({ provider: { async openBuild(request) {
      const id = requests.push(request);
      return {
        artifactFor: vi.fn(),
        watchFiles: [file],
        isCurrent: () => id !== 2,
        close: () => { closed.push(id); },
      };
    } } });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const context = pluginContext();
    const hot = { on: vi.fn(), off: vi.fn(), send: vi.fn() };
    Object.assign(context.environment, { hot, moduleGraph: { invalidateAll: vi.fn() } });
    const watcher = { add: vi.fn(), unwatch: vi.fn() };
    const config = { ...resolvedConfig(), root, server: {} };
    await invoke(guard, "configResolved", undefined, config);
    await invoke(guard, "configureServer", undefined, { config, watcher, environments: { client: context.environment } });
    const edit = () => invoke(guard, "hotUpdate", context, { file, type: "update", modules: [] });
    await invoke(guard, "buildStart", context);
    expect(closed).toEqual([]);
    await edit();
    expect(closed).toEqual([1, 2]);
    expect(hot.send).toHaveBeenLastCalledWith(expect.objectContaining({ type: "error" }));
    await edit();
    expect(hot.send).toHaveBeenLastCalledWith({ type: "full-reload", path: "*" });
    expect(requests).toHaveLength(3);
    requests[0]!.onWatchFile!(resolve(root, "../obsolete.ts"));
    expect(watcher.add).not.toHaveBeenCalled();
    await invoke(guard, "closeBundle", context);
    expect(closed).toEqual([1, 2, 3]);
  });

  it("does not recreate a withdrawn build for a receipt or discard a newer build for an old callback", async () => {
    const closed: number[] = [];
    let active = 0;
    let stale = true;
    const context = { ...pluginContext(), addWatchFile: vi.fn() };
    Object.assign(context.environment.config, { root: tmpdir(), build: { watch: {} } });
    const receipt = vi.fn<() => Promise<void>>().mockImplementationOnce(async () => {
      await invoke(guard, "buildStart", context);
      throw new Error("prior callback failed");
    });
    const preset = aureliaAot({
      provider: { async openBuild() {
        const id = ++active;
        return {
          artifactFor: vi.fn(),
          staleCompilerInput: () => stale ? "card.js" : undefined,
          close: () => { closed.push(id); },
        };
      } },
      receipt: { onReceipt: receipt },
    });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");
    const publish = () => invoke(requiredPlugin(preset, "aurelia-aot:receipt"), "generateBundle", context, {}, {});
    await invoke(guard, "configResolved", undefined, resolvedConfig({ watch: {} }));
    try {
      await invoke(guard, "buildStart", context);
      await expect(invoke(guard, "generateBundle", context, {}, {})).rejects.toMatchObject({
        code: "AOT_VITE_SOURCE_AUTHORITY", sourcePath: "card.js",
      });
      await expect(publish()).rejects.toMatchObject({ code: "AOT_VITE_SESSION_NOT_STARTED" });
      expect(context.emitFile).not.toHaveBeenCalled();
      expect(receipt).not.toHaveBeenCalled();
      expect(closed).toEqual([1]);

      stale = false;
      await invoke(guard, "buildStart", context);
      await invoke(guard, "generateBundle", context, {}, {});
      await expect(publish()).rejects.toThrow("prior callback failed");
      expect(closed).toEqual([1, 2]);
      await invoke(guard, "generateBundle", context, {}, {});
      await publish();
      expect(receipt).toHaveBeenCalledTimes(2);
    } finally {
      await invoke(guard, "closeWatcher", context);
    }
    expect(closed).toEqual([1, 2, 3]);
  });

  it("refuses a cached watch target after an earlier extension appears, then permits the restored edge", async () => {
    const root = await mkdtemp(join(tmpdir(), "aot-edges-"));
    const sourcePath = join(root, "main.ts");
    const selected = join(root, "stamp.ts");
    const earlier = join(root, "stamp.js");
    const source = 'import { Stamp } from "./stamp"; console.log(Stamp);';
    const transformSource = vi.fn(async () => null);
    const plan = { imports: [{ specifier: "./stamp", sourcePath: selected }], matchesScriptBindings: () => true };
    const plugins = aureliaAot({ provider: { async openBuild() {
      return {
        artifactFor: vi.fn(),
        packageImportsFor: () => plan,
        ownsSource: () => true,
        transformSource,
      };
    } } });
    const guard = requiredPlugin(plugins, "aurelia-aot:guard");
    const sources = requiredPlugin(plugins, "aurelia-aot:sources");
    const ctx = pluginContext();
    const config = {
      ...ctx.environment.config, root, build: { ...ctx.environment.config.build, watch: {} },
      resolve: { extensions: [".js", ".ts"] },
    };
    const context = {
      ...ctx, environment: { ...ctx.environment, config },
      addWatchFile: vi.fn(), resolve: vi.fn(async () => ({ id: selected })),
    };
    const transform = async () => {
      await invoke(guard, "buildStart", context);
      return invoke(sources, "transform", context, source, sourcePath);
    };
    try {
      await invoke(guard, "configResolved", undefined, { ...resolvedConfig({ watch: {} }), root });
      await writeFile(selected, "export class Stamp {}");
      await expect(transform()).resolves.toBeNull();
      expect(context.addWatchFile).toHaveBeenCalledWith(selected);
      expect(transformSource).toHaveBeenCalledTimes(1);

      // Resolution still returns .ts, but a fresh resolution now prefers .js.
      await writeFile(earlier, "export class Stamp {}");
      await expect(transform()).rejects.toThrow(/earlier candidate.*stamp\.js/u);
      expect(context.addWatchFile).toHaveBeenCalledWith(earlier);
      expect(transformSource).toHaveBeenCalledTimes(1);

      await rm(earlier);
      await expect(transform()).resolves.toBeNull();
      expect(transformSource).toHaveBeenCalledTimes(2);
      expect(context.resolve).toHaveBeenCalledWith("./stamp", sourcePath, { skipSelf: true });
    } finally {
      await invoke(guard, "closeWatcher", context);
      await rm(root, { recursive: true, force: true });
    }
  });

  it("accepts watch builds and client serve but rejects SSR, workers, and non-client environments", async () => {
    const preset = aureliaAot({ provider: artifactProvider() });
    const guard = requiredPlugin(preset, "aurelia-aot:guard");

    await expect(invoke(guard, "config", undefined, {}, { command: "serve", mode: "development" }))
      .resolves.toHaveProperty("optimizeDeps.include");
    await invoke(guard, "configResolved", undefined, resolvedConfig({ watch: {} }));
    await expect(invoke(guard, "configResolved", undefined, resolvedConfig({ ssr: "main.ts" })))
      .rejects.toMatchObject({ code: "AOT_VITE_UNSUPPORTED_BUILD" });
    await expect(invoke(guard, "configResolved", undefined, resolvedConfig({}, true)))
      .rejects.toMatchObject({ code: "AOT_VITE_UNSUPPORTED_BUILD" });

    await invoke(guard, "configResolved", undefined, resolvedConfig());
    const serverContext = pluginContext("ssr", "server");
    await expect(invoke(guard, "buildStart", serverContext))
      .rejects.toMatchObject({ code: "AOT_VITE_UNSUPPORTED_BUILD" });
  });
});

describe("AOT template query", () => {
  it("preserves unrelated queries while adding and removing its own claim", () => {
    const marked = toAotTemplateSpecifier("./app.html?inline#view");
    expect(marked).toBe("./app.html?inline&aurelia-aot#view");
    expect(isAotTemplateId(marked)).toBe(true);
    expect(sourcePathFromAotTemplateId(marked)).toBe("./app.html?inline");
    expect(isAotTemplateId("./app.html?not-aurelia-aot")).toBe(false);
  });
});

function artifactProvider(
  create: (sourcePath: string) => AotTemplateArtifact = (sourcePath) => artifact(sourcePath, "digest"),
): AotArtifactProvider {
  return {
    async openBuild() {
      return {
        async artifactFor({ sourcePath }) {
          return create(sourcePath);
        },
      };
    },
  };
}

function artifact(sourcePath: string, digest: string): AotTemplateArtifact {
  return {
    sourcePath,
    code: "export const template = 1;",
    map: null,
    digest,
  };
}

function sourceTransform(
  sourcePath: string,
  sourceCode: string,
  map: AotSourceTransformArtifact["map"] = null,
  resourceCount = 1,
): AotSourceTransformArtifact {
  const resources = Array.from({ length: resourceCount }, (_, index) => ({
    resourceKey: `resource-${index}`,
    compilerVariantKey: `variant-${index}`,
    definitionName: `proof-${index}`,
    carrierKind: "define-call",
    carrierStart: 0,
    carrierEnd: 0,
    payloadDigest: `payload-digest-${index}`,
    payloadSpecifier: `virtual:aurelia-aot/payload/proof-${index}`,
  }));
  const imports = resources.map((resource, index) =>
    `import payload${index} from ${JSON.stringify(resource.payloadSpecifier)};`
  );
  return {
    sourcePath,
    code: [
      "import { apply } from 'virtual:aurelia-aot/runtime-proof';",
      ...imports,
      sourceCode,
      `globalThis.__proof = apply(payload0);`,
    ].join("\n"),
    map,
    digest: "source-transform-digest",
    runtimeModuleSpecifier: "virtual:aurelia-aot/runtime-proof",
    resources,
    configurations: [],
    browserFacades: [],
  };
}

function configurationSourceTransform(sourcePath: string, sourceCode: string): AotSourceTransformArtifact {
  return {
    sourcePath,
    code: [
      "import { AotConfiguration as __aotConfiguration } from 'virtual:aurelia-aot/configuration/proof';",
      sourceCode.replace("StandardConfiguration", "__aotConfiguration"),
    ].join("\n"),
    map: null,
    digest: "configuration-source-transform",
    runtimeModuleSpecifier: null,
    resources: [],
    configurations: [{
      valueStart: sourceCode.indexOf("StandardConfiguration"),
      valueEnd: sourceCode.indexOf("StandardConfiguration") + "StandardConfiguration".length,
      moduleSpecifier: "virtual:aurelia-aot/configuration/proof",
      expectedDigest: "configuration-digest",
      exportName: "AotConfiguration",
      localName: "__aotConfiguration",
    }],
    browserFacades: [],
  };
}

function browserFacadeSourceTransform(sourcePath: string, sourceCode: string): AotSourceTransformArtifact {
  const referenceStart = sourceCode.indexOf("Aurelia");
  return {
    sourcePath,
    code: [
      "import { AotBrowserAurelia as __aotBrowserFacade } from 'virtual:aurelia-aot/configuration/proof';",
      sourceCode.replace("Aurelia", "__aotBrowserFacade"),
    ].join("\n"),
    map: null,
    digest: "browser-facade-source-transform",
    runtimeModuleSpecifier: null,
    resources: [],
    configurations: [],
    browserFacades: [{
      referenceStart,
      referenceEnd: referenceStart + "Aurelia".length,
      moduleSpecifier: "virtual:aurelia-aot/configuration/proof",
      expectedDigest: "configuration-digest",
      exportName: "AotBrowserAurelia",
      localName: "__aotBrowserFacade",
    }],
  };
}

function virtualArtifact(specifier: string): AotVirtualModuleArtifact {
  if (specifier === "virtual:aurelia-aot/runtime-proof") {
    return {
      specifier,
      code: "export const apply = value => value;",
      map: null,
      digest: "runtime-digest",
    };
  }
  const index = Number(specifier.slice(specifier.lastIndexOf("-") + 1));
  return {
    specifier,
    code: "export default 'compiled-payload';",
    map: {
      version: 3,
      file: "payload.js",
      sources: ["template.html"],
      sourcesContent: ["<template></template>"],
      names: [],
      mappings: "AAAA",
    },
    digest: `payload-digest-${index}`,
  };
}

function requiredPlugin(preset: readonly Plugin[], name: string): Plugin {
  const plugin = preset.find((candidate) => candidate.name === name);
  if (plugin == null) {
    throw new Error(`Missing plugin '${name}'.`);
  }
  return plugin;
}

async function invoke(
  plugin: Plugin,
  hookName: keyof Plugin,
  context: unknown,
  ...args: unknown[]
): Promise<unknown> {
  const hook = plugin[hookName] as unknown;
  if (hook == null) {
    throw new Error(`Plugin '${plugin.name}' has no '${String(hookName)}' hook.`);
  }
  const handler = typeof hook === "function"
    ? hook
    : (hook as { readonly handler: (...values: unknown[]) => unknown }).handler;
  return await Reflect.apply(handler, context, args);
}

function pluginContext(name = "client", consumer: "client" | "server" = "client") {
  const environment = {
    name,
    config: {
      consumer,
      build: { sourcemap: true },
    },
  };
  return {
    environment,
    resolve: vi.fn(async (source: string) => ({
      id: `C:/app/${source.replace(/^\.\//, "")}`,
      external: false,
      moduleSideEffects: true,
    })),
    getModuleIds: vi.fn(() => [
      "C:/app/main.ts",
      "C:/app/app.html?aurelia-aot",
    ].values()),
    getModuleInfo: vi.fn((id: string) => ({
      id,
      isEntry: id.endsWith("main.ts"),
      importedIds: id.includes("app.html") ? ["C:/app/dependency.ts"] : [],
      dynamicallyImportedIds: [],
      importers: id.endsWith("main.ts") ? [] : ["C:/app/main.ts"],
      dynamicImporters: [],
    })),
    emitFile: vi.fn((_asset: { readonly fileName?: string; readonly source?: string }) => "receipt-reference"),
  };
}

function resolvedConfig(
  build: { readonly watch?: object | null; readonly ssr?: false | string } = {},
  isWorker = false,
): ResolvedConfig {
  return {
    root: "C:/app",
    mode: "production",
    command: "build",
    isWorker,
    build: {
      watch: null,
      ssr: false,
      ...build,
    },
  } as unknown as ResolvedConfig;
}

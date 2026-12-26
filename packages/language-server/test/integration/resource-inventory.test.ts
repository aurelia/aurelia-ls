import { expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AureliaProtocolRequest,
  type AureliaSupportSnapshotResponse,
  type RelatedFileSourcesResponse,
  type RelatedFilesResponse,
  type ResourceInventoryResponse,
  type TemplateResourceAvailabilityResponse,
} from "../../src/protocol.js";
import {
  copyFixtureDirectory,
  createFixture,
  changeDocument,
  fileUri,
  initialize,
  openDocument,
  startServer,
  waitForExit,
} from "./helpers/lsp-harness.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const helloWorldFixture = path.join(repoRoot, "fixtures", "hello-world");
const conventionFixture = path.join(
  repoRoot,
  "packages",
  "semantic-runtime",
  "fixtures",
  "pressure",
  "resource-conventions-scoped",
);

test("resource discovery transports exact project inventory and cursor-selected availability", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  seedAdversarialResourceDiscovery(fixture);
  const { connection, child, dispose, getStderr } = startServer(fixture);

  try {
    await initialize(connection, child, getStderr, fixture);
    const productCardUri = fileUri(fixture, "src/components/product-card.ts");
    const productCardPath = path.join(fixture, "src/components/product-card.ts");
    const productCardText = fs.readFileSync(productCardPath, "utf8");
    openDocument(connection, productCardUri, "typescript", productCardText);
    const result = await connection.sendRequest<ResourceInventoryResponse>(
      AureliaProtocolRequest.ResourceInventory,
      {},
    );

    expect(result.fingerprint).not.toBe("");
    expect(result.projects).toHaveLength(1);
    const project = result.projects[0]!;
    expect(project.status).toBe("ready");
    if (project.status !== "ready") throw new Error(project.message);
    expect(project.answer).toMatchObject({
      schemaVersion: "0.2",
      result: "answered",
      selection: "not-applicable",
      page: null,
    });
    expect(project.typeSurfacesIncluded).toBe(false);
    expect(new Set(project.resources.map((resource) => resource.identityKey)).size).toBe(project.resources.length);
    expect(project.resources.map((resource) => String(resource.kind))).not.toEqual(expect.arrayContaining([
      "binding-command",
      "attribute-pattern",
    ]));

    const productCard = project.resources.find((resource) =>
      resource.kind === "custom-element" && resource.name === "product-card"
    );
    expect(productCard).toBeDefined();
    expect(productCard?.navigation).toMatchObject({
      state: "available",
      location: {
        uri: fileUri(fixture, "src/components/product-card.ts"),
        role: "public-name",
      },
    });
    if (productCard?.navigation.state !== "available") {
      throw new Error("Expected product-card to have an authored navigation target.");
    }
    const initialProductCardLine = productCard.navigation.location.range.start.line;
    expect(productCard?.aliases).toEqual([
      expect.objectContaining({
        name: "store-card",
        source: expect.objectContaining({ state: "available" }),
        navigation: expect.objectContaining({ state: "available" }),
      }),
    ]);
    expect(sourceTargetText(productCardText, productCard?.aliases[0]?.navigation)).toBe("store-card");
    expect(productCard?.bindables).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: "item",
        attribute: "item",
        navigation: expect.objectContaining({ state: "available" }),
      }),
      expect.objectContaining({
        name: "labelText",
        attribute: "display-label",
        sources: expect.objectContaining({
          name: expect.objectContaining({ state: "available" }),
          attribute: expect.objectContaining({ state: "available" }),
        }),
      }),
    ]));
    const labelText = productCard?.bindables.find((bindable) => bindable.name === "labelText");
    expect(productCard?.bindables.every((bindable) => bindable.valueType == null)).toBe(true);
    expect(sourceTargetText(productCardText, labelText?.sources.name)).toBe("labelText");
    expect(sourceTargetText(productCardText, labelText?.sources.attribute)).toBe("display-label");

    const richResult = await connection.sendRequest<ResourceInventoryResponse>(
      AureliaProtocolRequest.ResourceInventory,
      { includeTypeSurfaces: true },
    );
    const richProject = richResult.projects[0];
    if (richProject?.status !== "ready") throw new Error("Expected rich resource inventory project.");
    expect(richProject.typeSurfacesIncluded).toBe(true);
    expect(richProject.resources.find((resource) =>
      resource.identityKey === productCard?.identityKey
    )?.bindables.find((bindable) => bindable.name === "labelText")?.valueType).toBe("string");

    const localPill = project.resources.find((resource) =>
      resource.kind === "custom-element" && resource.name === "local-pill"
    );
    expect(localPill).toMatchObject({
      locality: { kind: "local-template", ownerName: "my-app" },
      navigation: { state: "available", location: { role: "public-name" } },
    });
    expect(localPill?.bindables).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: "text",
        attribute: "display-text",
        navigation: expect.objectContaining({
          state: "available",
          location: expect.objectContaining({ role: "bindable-name" }),
        }),
      }),
    ]));

    const repeat = project.resources.find((resource) =>
      resource.kind === "template-controller" && resource.name === "repeat"
    );
    expect(repeat).toMatchObject({
      origin: {
        kind: "framework",
        packageName: "@aurelia/runtime-html",
        catalogOwnerKind: "core-framework",
      },
      navigation: { state: "unavailable", reason: "external-catalog" },
    });

    const templatePath = path.join(fixture, "src/my-app.html");
    const template = fs.readFileSync(templatePath, "utf8");
    const position = positionAt(template, template.indexOf("<product-card") + 1);
    const availability = await connection.sendRequest<TemplateResourceAvailabilityResponse>(
      AureliaProtocolRequest.TemplateResourceAvailability,
      { uri: fileUri(fixture, "src/my-app.html"), position },
    );
    expect(availability.fingerprint).toBe(result.fingerprint);
    expect(availability.projectSelection.status).toBe("exact");
    if (availability.projectSelection.status !== "exact") {
      throw new Error(`Expected exact project selection, received ${availability.projectSelection.status}.`);
    }
    expect(availability.projectSelection.answer.selection).toBe("exact");
    expect(availability.projectSelection.selectedTemplate?.definitionName).toBe("my-app");
    const scopedProductCard = availability.projectSelection.resources.find((row) =>
      row.resource.identityKey === productCard?.identityKey
    );
    expect(scopedProductCard).toMatchObject({
      state: "available",
      resource: { name: "product-card" },
    });
    expect(scopedProductCard?.availabilitySource.state).not.toBe("absent");
    const scopedLocalPill = availability.projectSelection.resources.find((row) =>
      row.resource.identityKey === localPill?.identityKey
    );
    expect(scopedLocalPill).toMatchObject({
      state: "available",
      resource: { identityKey: localPill?.identityKey, name: "local-pill" },
    });

    const shiftedProductCardText = `// shifts every authored resource token\n${productCardText}`;
    changeDocument(connection, productCardUri, shiftedProductCardText, 2);
    const refreshed = await waitForInventory(connection, (candidate) => {
      if (candidate.fingerprint === result.fingerprint) return false;
      const refreshedProject = candidate.projects.find((entry) => entry.status === "ready");
      if (refreshedProject?.status !== "ready") return false;
      const refreshedCard = refreshedProject.resources.find((resource) => resource.identityKey === productCard?.identityKey);
      return refreshedCard?.navigation.state === "available"
        && refreshedCard.navigation.location.range.start.line === initialProductCardLine + 1;
    });
    const refreshedProject = refreshed.projects.find((entry) => entry.status === "ready");
    if (refreshedProject?.status !== "ready") throw new Error("Expected refreshed resource project.");
    const refreshedCard = refreshedProject.resources.find((resource) => resource.identityKey === productCard?.identityKey);
    expect(refreshedCard?.navigation).toMatchObject({
      state: "available",
      location: { role: "public-name" },
    });
    expect(sourceTargetText(shiftedProductCardText, refreshedCard?.navigation)).toBe("product-card");

    const related = await connection.sendRequest<RelatedFilesResponse>(
      AureliaProtocolRequest.RelatedFiles,
      { uri: fileUri(fixture, "src/components/product-card.html") },
    );
    expect(related).toEqual([expect.objectContaining({
      uri: fileUri(fixture, "src/components/product-card.ts"),
      role: "component-source",
      elementName: "product-card",
      className: "ProductCard",
    })]);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test("related file keys only open visible projects and survive an independent entrypoint refusal", async () => {
  const component = [
    "import Aurelia, { customElement } from 'aurelia';",
    "import template from './panel.html';",
    "@customElement({ name: 'demo-panel', template }) export class Panel {}",
    "Aurelia.app({ host: document.body, component: Panel }).start();",
  ].join("\n");
  const projects = ["dashboard", "gallery", "reports"];
  const files = Object.fromEntries(projects.flatMap(name => [
    [`${name}/package.json`, JSON.stringify({ name, private: true, dependencies: { aurelia: "2.0.0-rc.2" } })],
    [`${name}/tsconfig.json`, JSON.stringify({ compilerOptions: { types: [], module: "ESNext" }, include: ["src"] })],
    [`${name}/src/panel.ts`, component],
    [`${name}/src/panel.html`, "<template>Panel</template>"],
  ]));
  const second = "gallery/src/standalone.ts";
  const root = createFixture({
    ...files,
    [second]: "import Aurelia from 'aurelia'; class Splash {} Aurelia.app(Splash).start();",
  });
  const { connection, child, dispose, getStderr } = startServer(root);
  try {
    await initialize(connection, child, getStderr, root, { projectRootHintUris: projects.map(name => fileUri(root, name)) });
    const sources = (sourceUris: string[], previousResultId?: string) =>
      connection.sendRequest<RelatedFileSourcesResponse>(AureliaProtocolRequest.RelatedFileSources, { sourceUris, previousResultId });
    const view = (name: string) => fileUri(root, `${name}/src/panel.html`);
    const pair = (name: string) => [view(name), fileUri(root, `${name}/src/panel.ts`)];
    const initial = await sources([view("dashboard")]);
    expect(initial.uris).toEqual(pair("dashboard"));
    const snapshot = await connection.sendRequest<AureliaSupportSnapshotResponse>(
      AureliaProtocolRequest.SupportSnapshot, { identitySalt: Buffer.alloc(32, 1).toString("base64url") },
    );
    // The pair is real, but only the visible app's compact proof was needed.
    expect(snapshot.analysisCache).toMatchObject({
      status: "available", cachedAppCount: 0, compactOwnershipCount: 1,
    });
    const visible = [view("dashboard"), view("gallery")];
    expect(await sources(visible, initial.resultId)).toEqual({
      uris: null, resultId: initial.resultId, entrypointSelectionRequired: ["gallery"],
    });
    expect(await connection.sendRequest(AureliaProtocolRequest.SourceOwnership, { uri: view("gallery") }))
      .toMatchObject({ templateOwned: false, entrypointSelectionRequired: ["gallery"] });
    expect(await connection.sendRequest(AureliaProtocolRequest.RelatedFiles, { uri: view("dashboard") }))
      .toEqual([expect.objectContaining({ uri: pair("dashboard")[1] })]);

    // An unsaved repair removes the second application graph; no restart or aggregate policy.
    openDocument(connection, fileUri(root, second), "typescript", "export class Splash {}");
    const repaired = await sources(visible, initial.resultId);
    expect(repaired.entrypointSelectionRequired).toBeUndefined();
    expect(repaired.uris).toEqual([...pair("dashboard"), ...pair("gallery")].sort());
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test("related files follow a deeply nested convention pair in both directions", async () => {
  const fixture = copyFixtureDirectory(conventionFixture);
  const sourceRelativePath = "src/features/catalog/deep-related-card.ts";
  const templateRelativePath = "src/features/catalog/deep-related-card.html";
  const sourcePath = path.join(fixture, sourceRelativePath);
  const templatePath = path.join(fixture, templateRelativePath);
  fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
  fs.writeFileSync(sourcePath, "export class DeepRelatedCard {}\n", "utf8");
  fs.writeFileSync(templatePath, "<template>Deep related card</template>\n", "utf8");
  const sourceUri = fileUri(fixture, sourceRelativePath);
  const templateUri = fileUri(fixture, templateRelativePath);
  const { connection, child, dispose, getStderr } = startServer(fixture);

  try {
    await initialize(connection, child, getStderr, fixture);
    openDocument(connection, sourceUri, "typescript", fs.readFileSync(sourcePath, "utf8"));
    openDocument(connection, templateUri, "html", fs.readFileSync(templatePath, "utf8"));

    const { uris: eligible, resultId } = await connection.sendRequest<{ uris: string[]; resultId: string }>(AureliaProtocolRequest.RelatedFileSources, {});
    expect(eligible).toEqual(expect.arrayContaining([templateUri, sourceUri]));
    expect(new Set(eligible).size).toBe(eligible.length);
    expect(eligible).not.toContain(fileUri(fixture, "src/main.ts"));
    expect(await connection.sendRequest(AureliaProtocolRequest.RelatedFileSources, { previousResultId: resultId }))
      .toEqual({ uris: null, resultId });

    expect(await connection.sendRequest<RelatedFilesResponse>(
      AureliaProtocolRequest.RelatedFiles,
      { uri: sourceUri },
    )).toEqual([{
      uri: templateUri,
      role: "component-template",
      elementName: "deep-related-card",
      className: "DeepRelatedCard",
    }]);
    expect(await connection.sendRequest<RelatedFilesResponse>(
      AureliaProtocolRequest.RelatedFiles,
      { uri: templateUri },
    )).toEqual([{
      uri: sourceUri,
      role: "component-source",
      elementName: "deep-related-card",
      className: "DeepRelatedCard",
    }]);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 30_000);

test("related files distinguish backing classes from registrations and offer each destination once", async () => {
  const fixture = copyFixtureDirectory(helloWorldFixture);
  const sources = {
    "src/main.ts": `import Aurelia, { customElement } from "aurelia";
import { One, Two, Three } from "./registrations";
@customElement({ name: "test-app", dependencies: [One, Two, Three], template: "<one-card></one-card>" })
class App {}
Aurelia.app({ host: document.body, component: App }).start();
`,
    "src/registrations.ts": `import { CustomElement } from "aurelia";
import { First, Second } from "./cards";
import { Third } from "./other";
import template from "./shared.html";
export const One = CustomElement.define({ name: "one-card", template }, First);
export const Two = CustomElement.define({ name: "two-card", template }, Second);
export const Three = CustomElement.define({ name: "third-card", template }, Third);
`,
    "src/cards.ts": "export class First {}\nexport class Second {}\n",
    "src/other.ts": "export class Third {}\n",
    "src/shared.html": "<template>Shared template</template>\n",
  };
  for (const [file, text] of Object.entries(sources)) {
    fs.writeFileSync(path.join(fixture, file), text, "utf8");
  }
  fs.appendFileSync(path.join(fixture, "src/aurelia-shim.d.ts"),
    '\ndeclare module "aurelia" { export const CustomElement: { define<T>(definition: object, target: T): T }; }\n');
  const { connection, child, dispose, getStderr } = startServer(fixture);
  try {
    await initialize(connection, child, getStderr, fixture);
    const related = (file: keyof typeof sources) => connection.sendRequest<RelatedFilesResponse>(
      AureliaProtocolRequest.RelatedFiles, { uri: fileUri(fixture, file) },
    );
    expect(await related("src/shared.html")).toEqual([
      { uri: fileUri(fixture, "src/cards.ts"), role: "component-source", elementName: "one-card", className: "First" },
      { uri: fileUri(fixture, "src/other.ts"), role: "component-source", elementName: "third-card", className: "Third" },
    ]);
    for (const file of ["src/cards.ts", "src/other.ts", "src/registrations.ts"] as const) {
      expect(await related(file)).toEqual([
        expect.objectContaining({ uri: fileUri(fixture, "src/shared.html"), role: "component-template" }),
      ]);
    }
    expect(await related("src/main.ts")).toEqual([]);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 30_000);

function seedAdversarialResourceDiscovery(fixture: string): void {
  const cardPath = path.join(fixture, "src/components/product-card.ts");
  const card = fs.readFileSync(cardPath, "utf8").replace(
    "  name: 'product-card',\n",
    "  name: 'product-card',\n  aliases: ['store-card'],\n",
  );
  fs.writeFileSync(cardPath, card);

  const templatePath = path.join(fixture, "src/my-app.html");
  const template = fs.readFileSync(templatePath, "utf8").replace(
    "<template>\n",
    `<template>\n  <template as-custom-element="local-pill">\n    <bindable name="text" attribute="display-text"></bindable>\n    <span>\${text}</span>\n  </template>\n  <local-pill display-text.bind="heading"></local-pill>\n`,
  );
  fs.writeFileSync(templatePath, template);
}

async function waitForInventory(
  connection: ReturnType<typeof startServer>["connection"],
  predicate: (response: ResourceInventoryResponse) => boolean,
  timeoutMs = 30_000,
): Promise<ResourceInventoryResponse> {
  const started = Date.now();
  let last: ResourceInventoryResponse | null = null;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await connection.sendRequest<ResourceInventoryResponse>(AureliaProtocolRequest.ResourceInventory, {});
      if (predicate(last)) return last;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for refreshed resource inventory; last=${JSON.stringify(last)}`);
}

function sourceTargetText(
  text: string,
  target: { readonly state: string; readonly location?: { readonly range: { readonly start: { readonly line: number; readonly character: number }; readonly end: { readonly line: number; readonly character: number } } } } | undefined,
): string | null {
  if (target?.state !== "available" || target.location == null) return null;
  const start = offsetAt(text, target.location.range.start);
  const end = offsetAt(text, target.location.range.end);
  return text.slice(start, end);
}

function positionAt(text: string, offset: number): { readonly line: number; readonly character: number } {
  const prefix = text.slice(0, offset);
  const lines = prefix.split(/\r?\n/);
  return { line: lines.length - 1, character: lines.at(-1)?.length ?? 0 };
}

function offsetAt(text: string, position: { readonly line: number; readonly character: number }): number {
  const lines = text.split(/\r?\n/);
  let offset = 0;
  for (let line = 0; line < position.line; line++) {
    offset += (lines[line]?.length ?? 0) + 1;
  }
  return offset + position.character;
}

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  answerFrameworkDi,
  answerFrameworkEvaluator,
  createSourceProject,
  readEvaluationEffectTrace,
  readFrameworkMaterializationIndex,
  readFrameworkConfigurationDiWorld,
  readFrameworkModuleBootIndex,
} from "@aurelia-ls/atlas/analysis";

function configurationProject(root, useClassKeys = false) {
  const packages = ["kernel", "router", "validation", "runtime-html"].map(id => ({
    id,
    packageName: `@aurelia/${id}`,
    rootPath: `aurelia/packages/${id}`,
    tsconfigPath: `aurelia/packages/${id}/tsconfig.json`,
  }));
  const paths = Object.fromEntries(packages.map(pkg =>
    [pkg.packageName, [path.join(root, pkg.rootPath, "src/index.ts")]]));
  function write(id, file, text) {
    writeFileSync(path.join(root, "aurelia/packages", id, "src", file + ".ts"), text);
  }
  for (const pkg of packages) {
    mkdirSync(path.join(root, pkg.rootPath, "src"), { recursive: true });
    writeFileSync(path.join(root, pkg.tsconfigPath), JSON.stringify({
      compilerOptions: { target: "ES2022", module: "esnext", moduleResolution: "bundler", paths }, include: ["src"],
    }));
  }
  write("kernel", "index", `
    export interface InterfaceSymbol<T> { readonly friendlyName: string; readonly $isInterface: true }
    export interface IRegistry { register(container: any): void }
    export const DI = { createInterface<T>(friendlyName: string, configure?: (x: any) => any): InterfaceSymbol<T> {
      return { $isInterface: true, friendlyName };
    }};
    export const Registration = { instance(key: unknown, value: unknown): IRegistry {
      return { register(container: any) { container.registerResolver(key, value); } };
    }};
  `);
  for (const id of ["router", "validation"]) {
    write(id, "index", `
      import { DI } from "@aurelia/kernel";
      export class Provider {}
      export const IService = DI.createInterface<Provider>("SharedKey", x => x.singleton(Provider));
    `);
  }
  write("runtime-html", "barrel", `
    export { IService as Left } from "@aurelia/router";
    export { IService as Right } from "@aurelia/validation";
    export type { InterfaceSymbol } from "@aurelia/kernel";
  `);
  write("runtime-html", "barrel-alias", `import { Left as Via } from "./barrel"; export { Via as Left };`);
  write("runtime-html", "diamond", `export * from "./barrel"; export * from "./barrel-alias";`);
  write("runtime-html", "clash", `export const Left = "different binding";`);
  write("runtime-html", "ambiguous", `export * from "./diamond"; export * from "./clash";`);
  write("runtime-html", "index", `
    import { Registration } from "@aurelia/kernel";
    import { Left, Right } from "./barrel";
    import * as namespace from "./diamond";
    export const linkedLeft = namespace.Left;
    export { Left as ambiguousLeft } from "./ambiguous";
    export { Left, Right } from "./barrel";
    declare function getRuntimeCondition(): boolean;
    declare function updateOptions(options: { enabled: boolean }): void;
    const runtimeFlag = getRuntimeCondition();
    function configure(c: any) {
      c.register(Registration.instance(Left, "before"));
      let enabled = true;
      enabled = false;
      if (enabled) c.register(Registration.instance(Left, "stale guard"));
      { let enabled = true; }
      if (enabled || 0x0n) c.register(Registration.instance(Left, "shadow or bigint"));
      let captured = true;
      const disable = () => { captured = false; };
      disable();
      if (captured) c.register(Registration.instance(Left, "stale captured guard"));
      let uncertain = true;
      if (runtimeFlag) uncertain = false;
      if (uncertain) c.register(Registration.instance(Left, "possible guard write"));
      const opts = { enabled: true };
      updateOptions(opts);
      if (opts.enabled) c.register(Registration.instance(Left, "opaque options"));
      if (false) c.register(Registration.instance(Left, "unreachable branch"));
      if (runtimeFlag) c.register(Registration.instance(Left, "conditional"));
      c.register(Registration.instance(Right, "after"));
      return;
      c.register(Registration.instance(Right, "unreachable tail"));
    }
    export const StandardConfiguration = { register(container: any) { return configure(container); } };
    export const DirectKeys = [Left, Right];
    export const Empty = [];
    const obj = {};
    export const aliasEqual = obj === obj;
    export const distinctEqual = obj === {};
    export const unknownEqual = runtimeFlag === true;
    export const coercion = 1 == "1";
    export const unknownBranch = runtimeFlag && "conditional";
    let marker = 0;
    false && (marker = 1);
    export const markerAfter = marker;
    declare const opaqueArray: any[];
    declare const opaqueObject: object;
    const items = [7, ...opaqueArray, 9];
    export const prefix = items[0];
    export const uncertainOffset = items[1];
    export const uncertainLength = items.length;
    export const overwritten = { x: 4, ...opaqueObject }.x;
    export const lastWrite = { ...opaqueObject, x: 5 }.x;
  `);
  if (useClassKeys) {
    write("runtime-html", "left", "export class Service {}");
    write("runtime-html", "right", "export class Service {}");
    write("runtime-html", "alias", 'export { Service as Via } from "./left";');
    write("runtime-html", "index", `
      import { Registration } from "@aurelia/kernel";
      import { Service as Left } from "./left";
      import { Service as Right } from "./right";
      import { Via } from "./alias";
      export class SharedProvider {}
      export const StandardConfiguration = { register(c: any) {
        c.register(Registration.instance(Left, SharedProvider), Registration.instance(Right, SharedProvider),
          Registration.instance(Via, SharedProvider));
      }};
    `);
  }
  return createSourceProject({ repoRoot: root, packages });
}

test("two class declarations remain distinct and a re-export uses its original DI key", () => {
  const root = mkdtempSync(path.join(tmpdir(), "atlas-class-key-"));
  try {
    const project = configurationProject(root, true);
    const ask = (projection, filters = {}) => answerFrameworkDi({
      lens: "framework.di", locus: { kind: "repo" }, projection, filters, budget: { rows: 100 },
    }, project).value;
    const slots = ask("world").configurationWorld.resolverSlots;
    assert.deepEqual(slots.map(slot => path.basename(slot.key.source.filePath)), ["left.ts", "right.ts", "left.ts"]);
    const routes = readFrameworkMaterializationIndex(project, {key: "Service"}).routes;
    assert.equal(routes.length, 2);
    const graph = ask("graph", { key: "Service", edgeKind: "key-materializes-through-route" }).diGraph;
    assert.equal(graph.edges.length, 2);
    const keyIds = new Set(graph.edges.map(edge => edge.fromNodeId));
    assert.equal(keyIds.size, 2);
    assert.deepEqual(graph.nodes.filter(node => keyIds.has(node.id)).map(node => path.basename(node.source.filePath)).sort(), ["left.ts", "right.ts"]);
    const alias = ask("graph", { key: "Via", edgeKind: "key-materializes-through-route" }).diGraph;
    assert.equal(alias.edges.length, 1);
    assert.equal(path.basename(alias.nodes.find(node => node.id === alias.edges[0].fromNodeId).source.filePath), "left.ts");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the framework world keeps declaration identity, configuration reachability and query closure", () => {
  const root = mkdtempSync(path.join(tmpdir(), "atlas-di-world-"));
  try {
    const project = configurationProject(root);
    const boot = readFrameworkModuleBootIndex(project).readPackage("runtime-html");
    const left = boot.readExportValue("Left");
    const right = boot.readExportValue("Right");
    assert.equal(left.kind, "object");
    assert.equal(right.kind, "object");
    assert.notStrictEqual(left, right);
    assert.strictEqual(boot.readExportValue("linkedLeft"), left);
    assert.equal(boot.readExportValue("ambiguousLeft").kind, "unknown");
    const missing = "absentExportForRetention";
    for (let i = 0; i < 100; i++) assert.equal(boot.readExportValue(missing).kind, "unknown");
    const matchingOpens = boot.evaluator.evaluate(boot.entryModuleKey).openValues.filter(value => value.reason.includes(missing));
    assert.equal(matchingOpens.length, 1);
    for (const [name, expected] of Object.entries({ aliasEqual: true, distinctEqual: false, coercion: true, markerAfter: 0, prefix: 7, lastWrite: 5 })) {
      assert.equal(boot.readExportValue(name).value, expected, name);
    }
    assert.equal(boot.readExportValue("unknownEqual").kind, "unknown");
    assert.equal(boot.readExportValue("unknownBranch").kind, "unknown");
    for (const name of ["uncertainOffset", "uncertainLength", "overwritten"]) assert.equal(boot.readExportValue(name).kind, "unknown", name);

    const ask = (projection, filters = {}, cursor, size = 100) => answerFrameworkDi({
      lens: "framework.di", projection, filters, locus: { kind: "repo" },
      page: { size, cursor }, budget: { evidencePerSubject: 0 },
    }, project);
    const keys = ask("keys", { key: "SharedKey" }).value.keys;
    assert.equal(keys.length, 2);
    const declarations = ask("graph", { key: "SharedKey", edgeKind: "declares-key" }).value.diGraph.edges;
    assert.deepEqual(new Set(declarations.map(row => row.toNodeId)), new Set(keys.map(k => k.id)));
    const routes = readFrameworkMaterializationIndex(project, { key: "SharedKey" }).routes.filter(row => row.strategy === "singleton");
    assert.deepEqual(routes.map(row => row.providerSource.filePath).sort(), keys.map(k => k.source.filePath).sort());

    const first = ask("world", {}, undefined, 1);
    assert.equal(first.outcome, "partial");
    assert.equal(first.page.total, 2);
    assert.equal(first.value.configurationWorld.resolverSlots[0].provider.name, "before");
    assert.match(first.openSeams[0].summary, /condition/);
    const second = ask("world", {}, first.page.nextCursor, 1);
    assert.equal(second.value.configurationWorld.resolverSlots[0].provider.name, "after");
    assert.equal(second.page.nextCursor, undefined);
    assert.equal(ask("world", { configurationExportName: "NoSuchConfiguration" }).outcome, "open");
    assert.equal(ask("world", { configurationExportName: "Empty" }).outcome, "miss");
    const explicit = ask("slots", { configurationExportName: "DirectKeys" });
    assert.deepEqual(explicit.value.configurationWorld.resolverSlots.map(slot => slot.key.source.filePath).sort(),
      keys.map(k => k.source.filePath).sort());

    const unrooted = { lens: "framework.evaluator", locus: { kind: "repo" }, projection: "effects", filters: { query: "define" } };
    assert.equal(answerFrameworkEvaluator(unrooted, project).outcome, "reroute");
    assert.throws(() => readEvaluationEffectTrace(project, { scheme: "workspace" }, { limit: 1 }), /Select a source/);
    const selector = { scheme: "declaration", name: "configure", filePath: "aurelia/packages/runtime-html/src/index.ts" };
    const a = readEvaluationEffectTrace(project, selector, { limit: 1, calleeName: "instance" });
    const b = readEvaluationEffectTrace(project, selector, { limit: 1, offset: a.nextOffset, calleeName: "instance" });
    assert.ok(a.totalEffects > 1);
    assert.equal(a.totalEffects, b.totalEffects);
    assert.ok(a.effects[0].sequence < b.effects[0].sequence);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("DI guards retain lexical writes once without confusing symbols, strings or local helpers", t => {
  const root = mkdtempSync(path.join(tmpdir(), "atlas-di-guards-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const rootPath = "aurelia/packages/runtime-html";
  const pkg = path.join(root, rootPath);
  mkdirSync(path.join(pkg, "src"), { recursive: true });
  writeFileSync(path.join(pkg, "tsconfig.json"), JSON.stringify({
    compilerOptions: { target: "ES2022", module: "esnext", moduleResolution: "bundler", strict: true }, include: ["src"]
  }));
  writeFileSync(path.join(pkg, "src/index.ts"), `
    export class Enabled {}
    export class Disabled {}
    export class Always {}
    interface Target { register(key: typeof Enabled): void }

    let enabled = true;
    function disable() { enabled = false; }
    disable();
    export const afterDisable = enabled;
    function local() { var enabled = true; return enabled; }
    local();
    export const afterLocal = enabled;

    const key: unknown = Symbol.for('slot');
    export const kind = typeof key;
    function remember() {
      let state = true;
      return () => { state = !state; return state; };
    }
    const change = remember();
    export const first = change();
    export const second = change();
    const registry = Symbol.for;
    export const sameRegistry = key === registry('slot');
    export const sameFreeze = Object.freeze === Object.freeze;
    export const concat = 'prefix' + key;
    function objectFreeze(_value: boolean) { return false; }
    const tcObjectFreeze = Object.freeze;

    export const StandardConfiguration = { register(c: Target) {
      if (enabled) c.register(Enabled); else c.register(Disabled);
    }};
    export const Nested = { register(c: Target) {
      let active = true;
      function flip() { active = false; }
      if (changed()) c.register(Enabled); else c.register(Disabled);
      function changed() { flip(); return active; }
    }};
    export const Once = { register(c: Target) {
      let active = true;
      function toggle() { active = !active; return active; }
      const result = toggle();
      if (result) c.register(Enabled); else c.register(Disabled);
      if (active) c.register(Always);
    }};
    export const Mutated = { register(c: Target) {
      const assign = () => { enabled = true; return enabled; };
      if (assign() && enabled) c.register(Enabled);
    }};
    export const Intern = { register(c: Target) {
      if (key === Symbol.for("slot") && key !== Symbol.for("other")) c.register(Enabled);
      if (key === 'symbol:slot') c.register(Disabled);
      if (typeof key === 'symbol') c.register(Always);
    }};
    export const Builtins = { register(c: Target) {
      const Symbol = { for(s: string) { return s; } };
      const Object = { freeze(_value: boolean) { return false; } };
      if (objectFreeze(true) || Object.freeze(true)) c.register(Enabled);
      if (Symbol.for('slot') === 'slot') c.register(Disabled);
      if (tcObjectFreeze(true)) c.register(Always);
    }};
    export const InitializerIsolation = { register(c: Target) {
      let active = true;
      const result = (() => { active = !active; return active; })();
      if (result || active) c.register(Enabled);
      const helper = { toggle() { active = !active; return active; } };
      const next = helper.toggle();
      if (next && active) c.register(Always);
    }};
    export const Initializer = { register(c: Target) {
      let active = false;
      function install() { active = !active; c.register(Always); }
      const ignored = install();
      if (active) c.register(Enabled);
    }};
    export const Uncertain = { register(c: Target) {
      let active = true;
      function change() { active = false; }
      if (Math.random()) change();
      if (active) c.register(Enabled);
    }};
  `);
  const project = createSourceProject({ repoRoot: root, packages: [
    { id: "runtime-html", packageName: "@aurelia/runtime-html", rootPath, tsconfigPath: rootPath + "/tsconfig.json" }
  ] });
  try {
    const file = project.ownedSourceFilesForPackage("runtime-html").find(f => f.fileName.endsWith("index.ts"));
    assert.deepEqual(project.program.getSemanticDiagnostics(file).map(issue => issue.messageText), []);
    const boot = readFrameworkModuleBootIndex(project).readPackage("runtime-html");
    const slots = configurationExportName => {
      const answer = answerFrameworkDi({
        lens: "framework.di", locus: { kind: "repo" }, projection: "world",
        filters: { configurationExportName }, budget: { rows: 50 }
      }, project);
      return [answer.outcome, answer.value.configurationWorld.resolverSlots.map(slot => slot.key.name)];
    };
    assert.deepEqual({
      afterDisable: boot.readExportValue("afterDisable").value,
      afterLocal: boot.readExportValue("afterLocal").value,
      kind: boot.readExportValue("kind").value,
      first: boot.readExportValue("first").value,
      second: boot.readExportValue("second").value,
      sameRegistry: boot.readExportValue("sameRegistry").value,
      sameFreeze: boot.readExportValue("sameFreeze").value,
      concat: boot.readExportValue("concat").kind,
      mutated: slots("Mutated"),
      later: slots("StandardConfiguration"),
      nested: slots("Nested"),
      once: slots("Once"),
      intern: slots("Intern"),
      builtins: slots("Builtins"),
      initializer: slots("Initializer"),
      isolated: slots("InitializerIsolation"),
      uncertain: slots("Uncertain")
    }, {
      afterDisable: false, afterLocal: false, kind: "symbol", concat: "unknown",
      first: false, second: true, sameRegistry: true, sameFreeze: true, isolated: ["hit", ["Always"]],
      mutated: ["hit", ["Enabled"]], later: ["hit", ["Disabled"]],
      nested: ["hit", ["Disabled"]], once: ["hit", ["Disabled"]],
      intern: ["hit", ["Enabled", "Always"]], builtins: ["hit", ["Disabled", "Always"]],
      initializer: ["hit", ["Always", "Enabled"]], uncertain: ["open", []]
    });
  } finally { project.dispose(); }
});

test("provider scans only follow kernel resolve and its actual arguments", t => {
  const root = mkdtempSync(path.join(tmpdir(), "atlas-di-providers-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = {
    kernel: `
      export function resolve(...keys: unknown[]) { return keys; }
      export const all = (key: unknown) => ({ key });
    `,
    "runtime-html": `
      import { resolve as inject, all as every } from "@aurelia/kernel";
      import * as kernel from "@aurelia/kernel";
      class First {}
      class Second {}
      class All {}
      class Other {}
      class Decoy {}
      function choose(_key: unknown) { return Other; }
      class Unused { first = kernel.resolve(Decoy); }
      class Consumer {
        primary = inject(First, Second);
        collection = kernel.resolve(every(All));
        selected = inject(choose(Decoy));
        fromKeys(keys: unknown[]) {
          inject(...keys);
        }
        constructor() {
          const resolve = (_value: unknown) => undefined;
          resolve(Decoy);
        }
      }
      export const StandardConfiguration = { register(c: { register(key: typeof Consumer): void }) {
        c.register(Consumer);
      }};
    `
  };
  const packages = Object.keys(files).map(id => ({
    id, packageName: "@aurelia/" + id, rootPath: id, tsconfigPath: id + "/tsconfig.json"
  }));
  for (const pkg of packages) {
    mkdirSync(path.join(root, pkg.id, "src"), { recursive: true });
    writeFileSync(path.join(root, pkg.id, "src/index.ts"), files[pkg.id]);
    writeFileSync(path.join(root, pkg.tsconfigPath), JSON.stringify({
      compilerOptions: { target: "ES2022", module: "esnext", moduleResolution: "bundler", strict: true,
        paths: { "@aurelia/kernel": [path.join(root, "kernel/src/index.ts")] } }, include: ["src"]
    }));
  }
  const project = createSourceProject({ repoRoot: root, packages });
  try {
    const file = project.ownedSourceFilesForPackage("runtime-html").find(f => f.fileName.endsWith("index.ts"));
    assert.deepEqual(project.program.getSemanticDiagnostics(file).map(issue => issue.messageText), []);
    const world = readFrameworkConfigurationDiWorld(project);
    assert.deepEqual(world.resolverSlots.map(slot => slot.provider.name), ["Consumer"]);
    assert.deepEqual(world.variableDependencies.map(dep => [dep.access, dep.variableKey.expressionText]), [["resolve", "keys"]]);
    assert.deepEqual(world.dependencies.map(dep => [dep.ownerProvider.name, dep.access, dep.dependencyKey.name]), [
      ["Consumer", "resolve", "First"], ["Consumer", "resolve", "Second"],
      ["Consumer", "get-all", "All"], ["Consumer", "resolve", "Other"]
    ]);
  } finally { project.dispose(); }
});

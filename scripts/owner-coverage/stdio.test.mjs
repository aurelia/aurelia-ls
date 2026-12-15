import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { readStdio, stdioEnv } from "./stdio.mjs";

// Small synthetic V8 receipt: no server or repository build needed.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "stdio sample "));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const { AURELIA_LS_STDIO_COVERAGE_DIRECTORY: coverage } = stdioEnv(root);
  const entry = join(root, "packages/language-server/out/main.js");
  const handler = join(root, "packages/language-server/out/handlers/diagnostics.js");
  const source = join(root, "packages/language-server/src/handlers/diagnostics.ts");
  const marker = "isClientOwnedProjectConfigurationParserDiagnostic";
  const names = ["registerDiagnosticHandlers", "documentDiagnostics", "isNativeProjectConfiguration", marker];
  const lines = names.map(name => `function ${name}() {}`);
  const code = lines.join("\n");
  const map = { version: 3, file: "diagnostics.js", sourceRoot: "", names: [],
    sources: ["../../src/handlers/diagnostics.ts"], mappings: "AAAA;AACA;AACA;AACA" };
  mkdirSync(dirname(source), { recursive: true });
  mkdirSync(dirname(handler), { recursive: true });
  writeFileSync(source, code);
  writeFileSync(handler, code);
  writeFileSync(handler + ".map", JSON.stringify(map));
  writeFileSync(entry, "0");
  const parent = { workerPid: 12, pid: 34, argv: [process.execPath, entry, "--stdio"], code: 0, signal: null, coverage };
  const url = pathToFileURL(handler).href;
  const moduleEntry = endOffset => ({ functionName: "", ranges: [{ startOffset: 0, endOffset, count: 1 }] });
  const functions = names.map((functionName, i) => {
    const startOffset = code.indexOf(lines[i]);
    return { functionName, ranges: [{ startOffset, endOffset: startOffset + lines[i].length, count: [1, 6, 3, 0][i] }] };
  });
  const native = {
    result: [
      { scriptId: "1", url: pathToFileURL(entry).href, functions: [moduleEntry(1)] },
      { scriptId: "2", url, functions: [moduleEntry(code.length), ...functions] },
    ],
    "source-map-cache": {
      [url]: { lineLengths: lines.map(l => l.length), data: { ...map, sources: [pathToFileURL(source).href] } },
    },
  };
  const write = (name, value) => writeFileSync(join(coverage, name), JSON.stringify(value));
  const save = () => write("coverage-34-123456-0.json", native);
  const read = () => readStdio(root, root);
  return { write, save, read, native, parent, functions, marker, url };
}

test("stdio needs a clean, independent parent and one profile for that child and thread", t => {
  const { write, save, read, parent } = fixture(t);
  assert.throws(read, /Missing stdio parent/);
  write("parent.json", parent);
  assert.throws(read, /Missing or ambiguous stdio child profile/);
  save();
  for (const [changes, reason] of [
    [{ pid: 12 }, /Invalid stdio PID/],
    [{ pid: 99 }, /Wrong stdio PID or thread/],
    [{ signal: "SIGKILL" }, /did not exit cleanly/],
    [{ argv: [process.execPath, "other/main.js", "--stdio"] }, /Wrong language server entry/],
  ]) {
    write("parent.json", { ...parent, ...changes });
    assert.throws(read, reason);
  }
  write("parent.json", parent);
  assert.equal(read().pid, 34);
  write("coverage-34-123456-1.json", {});
  assert.throws(read, /ambiguous stdio child profile/);
});

test("stdio distinguishes a measured zero from absent or ambiguous functions and remap drift", t => {
  const { write, save, read, native, parent, functions, marker, url } = fixture(t);
  write("parent.json", parent);
  save();
  assert.equal(read().functions[marker].count, 0);
  assert.equal(read().functions.documentDiagnostics.count, 6);
  const script = native.result[1];
  script.functions.pop();
  save();
  assert.throws(read, /Missing or ambiguous stdio function isClientOwned/);
  // Two distinct locations claiming the same name.
  script.functions.push(functions[3], { ...functions[3], ranges: [{ startOffset: 1, endOffset: 2, count: 0 }] });
  save();
  assert.throws(read, /ambiguous stdio function isClientOwned/);
  script.functions.pop();
  functions[1].ranges[0].count = 0;
  save();
  assert.throws(read, /Unexpected stdio call count for documentDiagnostics/);
  functions[1].ranges[0].count = 6;
  functions[3].ranges.push({ ...functions[3].ranges[0], count: 1 });
  save();
  assert.throws(read, /Duplicate stdio range/);
  functions[3].ranges.pop();
  const cache = native["source-map-cache"][url];
  const map = cache.data;
  for (const drift of [{ mappings: "AAAA" }, { version: 2 }, { file: "other.js" },
    { sourceRoot: "other" }, { sourcesContent: ["unrelated"] }]) {
    cache.data = { ...map, ...drift };
    save();
    assert.throws(read, /source map drift/);
  }
});

test("stdio rejects alternate owner spellings and reused script IDs, not unrelated scripts", t => {
  const { write, save, read, native, parent, url } = fixture(t);
  write("parent.json", parent);
  const [main, handler] = native.result;
  native.result.push({ url: "node:fs", scriptId: "3" });
  save();
  assert.equal(read().pid, parent.pid);
  for (const alias of [url + "?copy", url.replace("diagnostics.js", "%64iagnostics.js"),
    native["source-map-cache"][url].data.sources[0]]) {
    native.result.push({ ...handler, scriptId: "4", url: alias });
    save();
    assert.throws(read, /ambiguous stdio script/);
    native.result.pop();
  }
  main.scriptId = handler.scriptId;
  save();
  assert.throws(read, /ambiguous stdio script ID/);
});

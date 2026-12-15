import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import ts from "typescript";

export function stdioEnv(dir) {
  const coverage = join(dir, "stdio");
  mkdirSync(coverage);
  return { AURELIA_LS_STDIO_COVERAGE_DIRECTORY: coverage };
}

function one(items, label) {
  assert.equal(items.length, 1, `Missing or ambiguous stdio ${label}`);
  return items[0];
}

function readReceipt(file) {
  const stat = lstatSync(file);
  assert(stat.isFile() && stat.nlink === 1, `Not a private stdio receipt: ${file}`);
  return readFileSync(file, "utf8");
}

// This explicit sample, not the general worker collector, knows the protocol history:
// three full renders, each followed by a validating reuse. HTML isn't project JSON.
const calls = {
  registerDiagnosticHandlers: 1,
  documentDiagnostics: 6,
  isNativeProjectConfiguration: 3,
  isClientOwnedProjectConfigurationParserDiagnostic: 0,
};

function sampleFunctions(script, cache, source, emitted) {
  const js = ts.createSourceFile(emitted, readFileSync(emitted, "utf8"), ts.ScriptTarget.Latest);
  const src = ts.createSourceFile(source, readFileSync(source, "utf8"), ts.ScriptTarget.Latest);
  const map = JSON.parse(readFileSync(emitted + ".map", "utf8"));
  // Node resolves sources to file URLs. The rest must match the verified tsc
  // map, including its provenance, not just its VLQ position table.
  assert(isDeepStrictEqual(cache?.data, { ...map, sources: [pathToFileURL(source).href] }),
    "Native diagnostics source map drift");
  assert.deepEqual(cache.lineLengths, js.text.split("\n").map(line => line.length), "Native diagnostics line lengths differ");
  const positions = new SourceMap(map);
  const declaration = (file, name) => one(file.statements.filter(node =>
    ts.isFunctionDeclaration(node) && node.name?.text === name), `declaration ${name} in ${file.fileName}`);
  return Object.fromEntries(Object.entries(calls).map(([name, expected]) => {
    const fn = one(script.functions.filter(entry => entry.functionName === name), `function ${name}`);
    const { count, startOffset, endOffset } = fn.ranges[0];
    const decl = declaration(js, name);
    const start = decl.modifiers?.find(ts.isAsyncModifier)
      ?? decl.getChildren(js).find(node => node.kind === ts.SyntaxKind.FunctionKeyword);
    assert.equal(startOffset, start.getStart(js), `Wrong start for ${name}`);
    assert.equal(endOffset, decl.end, `Wrong end for ${name}`);
    const point = js.getLineAndCharacterOfPosition(startOffset);
    const mapped = positions.findEntry(point.line, point.character);
    const original = src.getLineAndCharacterOfPosition(declaration(src, name).name.getStart(src));
    assert.equal(mapped.originalLine, original.line, `Wrong source line for ${name}`);
    assert.equal(count, expected, `Unexpected stdio call count for ${name}`);
    return [name, { count, startOffset, endOffset, generatedLine: point.line + 1, line: original.line + 1 }];
  }));
}

// Keep V8 script offsets and counts separate from Vitest's remapped worker totals.
export function readStdio(dir, root) {
  const folder = join(dir, "stdio");
  assert(lstatSync(folder, { throwIfNoEntry: false })?.isDirectory(), "Missing or linked stdio coverage directory");
  const names = readdirSync(folder);
  assert(names.includes("parent.json"), "Missing stdio parent receipt");
  const profile = one(names.filter(name => name !== "parent.json"), "child profile");
  const { workerPid, pid, argv, code, signal, coverage } = JSON.parse(readReceipt(join(folder, "parent.json")));
  assert(Number.isSafeInteger(workerPid) && workerPid > 0 && Number.isSafeInteger(pid) && pid > 0 && workerPid !== pid,
    "Invalid stdio PID evidence");
  const entry = join(root, "packages/language-server/out/main.js");
  const handler = join(root, "packages/language-server/out/handlers/diagnostics.js");
  const source = join(root, "packages/language-server/src/handlers/diagnostics.ts");
  assert.equal(coverage, folder, "Foreign stdio receipt directory");
  assert.deepEqual(argv, [process.execPath, entry, "--stdio"], "Wrong language server entry");
  assert.deepEqual([code, signal], [0, null], "Language server did not exit cleanly");
  assert.match(profile, new RegExp(`^coverage-${pid}-[0-9]+-0\\.json$`), "Wrong stdio PID or thread");
  const raw = readReceipt(join(folder, profile));
  const sha256 = createHash("sha256").update(raw).digest("hex");
  const native = JSON.parse(raw);
  const script = (file, twin) => {
    const url = pathToFileURL(file).href;
    const row = one(native.result.filter(item => {
      if (!item.url.startsWith("file:")) return false;
      const path = fileURLToPath(item.url);
      return relative(file, path) === "" || relative(twin, path) === "";
    }), `script ${file}`);
    assert.equal(row.url, url, "Expected exact stdio script URL");
    assert.match(row.scriptId, /^\d+$/u, "Invalid native script ID");
    one(native.result.filter(item => item.scriptId === row.scriptId), `script ID ${row.scriptId}`);
    const range = row.functions[0].ranges[0];
    assert.deepEqual(range, { startOffset: 0, endOffset: readFileSync(file, "utf8").length, count: 1 },
      `Unexpected stdio module entry for ${file}`);
    // A block must not contradict the outer count at the very same location.
    const seen = new Set();
    for (const fn of row.functions) {
      const outer = fn.ranges[0];
      for (const { startOffset, endOffset, count } of fn.ranges) {
        const key = `${startOffset}:${endOffset}`;
        assert(!seen.has(key), `Duplicate stdio range ${key}`);
        seen.add(key);
        assert([startOffset, endOffset, count].every(Number.isSafeInteger) && count >= 0
          && (outer.count || !count) && 0 <= outer.startOffset && outer.startOffset <= startOffset
          && startOffset < endOffset && endOffset <= outer.endOffset && outer.endOffset <= range.endOffset,
        `Invalid stdio range ${key}`);
      }
    }
    return row;
  };
  script(entry, join(root, "packages/language-server/src/main.ts"));
  const target = script(handler, source);
  const functions = sampleFunctions(target, native["source-map-cache"]?.[target.url], source, handler);
  return { workerPid, pid, entry, handler, profile, sha256, functions };
}

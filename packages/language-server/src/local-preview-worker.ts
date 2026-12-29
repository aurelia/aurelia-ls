// Separate from both the extension host and the (possibly busy) main LS worker.
// This entry has no client, workspace cache, application execution or LSP output.
import { closeSync, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { previewLocalDeclaration, type Snapshot } from "@aurelia-ls/semantic-runtime/local-preview";
import { decodeSourceText } from "@aurelia-ls/semantic-runtime/source-text";
import { fileKey, maxBytes, maxScripts, maxTemplate, scriptName, type PreviewInput, type PreviewLine } from "./local-preview-input.js";

function adjacent(root: string, directory: string) {
  const relative = path.relative(root, directory);
  return !path.isAbsolute(relative) && !relative.split(path.sep).some(p => p === ".." || p === "node_modules" || p === ".git");
}

function readSmallFile(file: string, remaining: number): string | undefined {
  // A directory entry alone can't tell a deduplicated file from a link.
  const info = lstatSync(file);
  if (!info.isFile() || info.size > remaining) return;
  const fd = openSync(file, "r");
  try {
    const actual = fstatSync(fd);
    if (!actual.isFile() || actual.dev !== info.dev || actual.ino !== info.ino || actual.size !== info.size) return;
    const bytes = Buffer.alloc(actual.size);
    let at = 0;
    while (at < bytes.length) {
      const n = readSync(fd, bytes, at, bytes.length - at, null);
      if (n === 0) return;
      at += n;
    }
    return decodeSourceText(bytes);
  } finally { closeSync(fd); }
}

function collect(input: PreviewInput): Map<string, Snapshot> | undefined {
  const directory = path.dirname(input.template.path);
  if (!adjacent(input.root, directory)
    || !lstatSync(input.template.path).isFile()
    || !adjacent(realpathSync.native(input.root), realpathSync.native(directory))) return;
  const scripts = new Map<string, Snapshot>();
  let remaining = maxBytes;
  for (const script of input.scripts) {
    if (fileKey(path.dirname(script.path)) !== fileKey(directory) || !scriptName(script.path)) return;
    const key = fileKey(script.path);
    if (scripts.has(key)) return;
    remaining -= Buffer.byteLength(script.text);
    if (remaining < 0 || scripts.size === maxScripts) return;
    scripts.set(key, script);
  }

  const dir = opendirSync(directory);
  try {
    // Don't truncate the search and then choose a first winner.
    for (let i = 0; i < 2048; i++) {
      const entry = dir.readSync();
      if (!entry) return scripts;
      if (!scriptName(entry.name) || entry.isDirectory()) continue;
      const file = path.join(directory, entry.name);
      const key = fileKey(file);
      const open = scripts.get(key);
      if (open) {
        if (open.path !== file || !lstatSync(file).isFile()) return;
        continue;
      }
      if (scripts.size === maxScripts) return;
      const text = readSmallFile(file, remaining);
      if (text == null) return;
      scripts.set(key, { path: file, text });
      remaining -= Buffer.byteLength(text);
      if (remaining < 0) return;
    }
  } finally { dir.closeSync(); }
}

function localLine(input: PreviewInput): PreviewLine | undefined {
  if (input.template.text.length > maxTemplate) return;
  const scripts = collect(input);
  if (!scripts?.size) return;
  const result = previewLocalDeclaration({ ...input, scripts: [...scripts.values()] });
  if (!result) return;
  if (result.kind === "local-member" && result.basis === "convention" && !input.allowConvention) return;

  // Independent sample at delivery. An earlier listing, a timestamp or
  // a successful parse is not a warrant to display yesterday's text.
  const live = collect(input);
  if (live?.size !== scripts.size) return;
  for (const [key, file] of scripts) {
    const current = live.get(key);
    if (current?.path !== file.path || current.text !== file.text) return;
  }
  const { start, end, owner, declaration } = result;
  const source = scripts.get(fileKey(declaration.path));
  if (!source || declaration.start < 0 || declaration.end > source.text.length || start >= end) return;
  const file = path.basename(declaration.path);
  if (!/^[\w. -]{1,60}$/.test(file) || !/^[\w$]{1,60}$/.test(owner)) return;
  if (result.kind === "element" || result.kind === "attribute") {
    return { start, end, summary: "Name match: " + owner + " in " + file, assumption: "Registration not checked." };
  }
  const member = result.kind === "local-member" ? result.expression : owner + "." + result.property;
  if (!/^[\w$.]{1,70}$/.test(member)) return;
  const type = result.type && /^[\w$.,<> |&[\]?]{1,55}$/.test(result.type) ? " · " + result.type : "";
  if (result.kind === "local-member" && !type) return;
  const assumption = result.kind === "bindable" ? "Bindable in " + file + "; use not checked."
    : "From " + file + "; binding scope and inputs not checked.";
  return { start, end, summary: "Possible: " + member + type, assumption };
}

if (parentPort) {
  try {
    parentPort.postMessage(localLine(workerData as PreviewInput));
  } catch {
    // Missing files, parser pressure and unreadable folders are ordinary
    // reasons not to offer a candidate. The original hover is still running.
    parentPort.postMessage(undefined);
  }
}

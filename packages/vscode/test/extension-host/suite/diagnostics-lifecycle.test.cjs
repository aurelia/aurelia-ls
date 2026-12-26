const assert = require("assert");
const fs = require("node:fs");
const path = require("path");
const { isDeepStrictEqual } = require("node:util");
const vscode = require("vscode");
const { connectEditorUi, waitFor } = require("./editor-ui.cjs");
const { diagnosticRows, expectedRows, observeWorker, passiveSettlement } = require("./passive-diagnostics.cjs");

const aureliaWorkspace = process.env.AURELIA_LS_EXTENSION_HOST_WORKSPACE;
const extensionId = "AureliaEffect.aurelia-2";
const diagnosticMarker = "missingLifecycleProblem";
const initialDirectory = "diagnostics-lifecycle";
const renamedDirectory = "diagnostics-lifecycle-renamed";
const initialTemplateName = "lifecycle-card.html";
const renamedTemplateName = "renamed-card.html";
const transientTemplateName = "transient-card.html";

if (!aureliaWorkspace) {
  throw new Error("AURELIA_LS_EXTENSION_HOST_WORKSPACE is required.");
}

suite("extension-host Aurelia Problems lifecycle", () => {
  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension(extensionId);
    assert(extension, `Expected extension ${extensionId} in the Extension Development Host.`);
    await extension.activate();
  });

  // The installed lane uses a Worker. The separate IPC control cannot
  // attest the Worker identity or its watched-file and refresh messages.
  if (process.env.AURELIA_LS_EXTENSION_HOST_EXPECTED_TRANSPORT === "worker") {
    test("passively delivers closed owner repairs and project exclusions to an untouched open view", async function() {
      this.timeout(300_000);
      // Earlier product-support cases explicitly open the primary config.
      // Use the runner's retired secondary copy, never a hidden model of it.
      const root = process.env.AURELIA_LS_EXTENSION_HOST_SECONDARY_WORKSPACE;
      assert(root && path.isAbsolute(root));
      const folderUri = vscode.Uri.file(root);
      assert(!vscode.workspace.getWorkspaceFolder(folderUri));
      const config = path.join(root, "aurelia.project.json");
      const admitted = '{"version":1}\n';
      fs.writeFileSync(config, admitted, { flag: "wx" });
      let directory;
      try {
        directory = fs.mkdtempSync(path.join(root, "src", "passive-"));
        const make = (name, html) => {
          const dir = path.join(directory, name);
          fs.mkdirSync(dir);
          const model = path.join(dir, "card.ts");
          const uri = vscode.Uri.file(path.join(dir, "card.html"));
          const source = viewModelText("card.html")
            .replace("diagnostic-lifecycle-card", "passive-" + name)
            .replace("DiagnosticLifecycleCard", "Passive" + name);
          fs.writeFileSync(model, source);
          fs.writeFileSync(uri.fsPath, html);
          return { uri, model, html, source };
        };
        const target = make("target", "<template>🚢 <span>${greeting}</span> <b>Label: ${nativeOnly}</b></template>\r\n");
        const peer = make("peer", "<template>\r\n  <p>🚢 ${greeting} ${peerSentinel}</p>\r\n</template>\r\n");
        await addAdmittedWorkspace(folderUri);
        await passiveDiskChanges(root, config, admitted, target, peer);
      } finally {
        const folder = vscode.workspace.getWorkspaceFolder(folderUri);
        if (folder?.uri.toString() === folderUri.toString()) await updateWorkspaceFoldersAndWait(folder.index, 1);
        fs.unlinkSync(config);
        if (directory) await deleteWorkspaceDirectoryIfPresent(vscode.Uri.file(directory));
      }
    });
  }

  test("clears exact old URI collections across file, folder, delete, membership, and session transitions", async function() {
    this.timeout(300_000);

    const workspaceUri = vscode.Uri.file(aureliaWorkspace);
    const configUri = vscode.Uri.joinPath(workspaceUri, "aurelia.project.json");
    const originalConfiguration = await vscode.workspace.fs.readFile(configUri);
    const activation = vscode.workspace.getConfiguration("aurelia", workspaceUri);
    const originalActivationMode = activation.inspect("activationMode")?.workspaceFolderValue;
    let primaryFolderRemoved = false;
    const retiredUris = new Map();

    try {
      let directoryUri = vscode.Uri.joinPath(workspaceUri, "src", initialDirectory);
      await vscode.workspace.fs.createDirectory(directoryUri);
      let viewModelUri = vscode.Uri.joinPath(directoryUri, "lifecycle-card.ts");
      let currentUri = vscode.Uri.joinPath(directoryUri, initialTemplateName);
      await vscode.workspace.fs.writeFile(viewModelUri, Buffer.from(viewModelText(initialTemplateName), "utf8"));
      await vscode.workspace.fs.writeFile(currentUri, Buffer.from(templateText(), "utf8"));

      await showDocument(currentUri);
      await expectAureliaProblem(currentUri, diagnosticMarker, "the planted lifecycle Problem");

      const fileRenamedUri = vscode.Uri.joinPath(directoryUri, renamedTemplateName);
      await renameWorkspaceResource(currentUri, fileRenamedUri);
      await rewriteViewModelTemplateImport(viewModelUri, renamedTemplateName);
      await showDocument(fileRenamedUri);
      await expectAureliaProblem(fileRenamedUri, diagnosticMarker, "the file-renamed current URI");
      await expectNoAureliaProblems(currentUri, "the file-renamed old URI");
      retiredUris.set(currentUri.toString(), currentUri);
      currentUri = fileRenamedUri;

      // Two opposite file moves inside the server's topology debounce window prove
      // that no transient URI collection survives while the final URI settles.
      const transientUri = vscode.Uri.joinPath(directoryUri, transientTemplateName);
      await renameWorkspaceResource(currentUri, transientUri);
      await rewriteViewModelTemplateImport(viewModelUri, transientTemplateName);
      await renameWorkspaceResource(transientUri, currentUri);
      await rewriteViewModelTemplateImport(viewModelUri, renamedTemplateName);
      await showDocument(currentUri);
      await expectAureliaProblem(
        currentUri,
        diagnosticMarker,
        "the final URI after rapid rename churn",
        120_000,
      );
      await expectNoAureliaProblems(transientUri, "the transient rename URI");
      retiredUris.set(transientUri.toString(), transientUri);

      const oldFolderTemplateUri = currentUri;
      const renamedDirectoryUri = vscode.Uri.joinPath(workspaceUri, "src", renamedDirectory);
      await renameWorkspaceResource(directoryUri, renamedDirectoryUri);
      directoryUri = renamedDirectoryUri;
      viewModelUri = vscode.Uri.joinPath(directoryUri, "lifecycle-card.ts");
      currentUri = vscode.Uri.joinPath(directoryUri, renamedTemplateName);
      await showDocument(currentUri);
      await expectAureliaProblem(currentUri, diagnosticMarker, "the folder-renamed current URI");
      await expectNoAureliaProblems(oldFolderTemplateUri, "the folder-renamed old URI");
      retiredUris.set(oldFolderTemplateUri.toString(), oldFolderTemplateUri);

      const retainedTemplate = await vscode.workspace.fs.readFile(currentUri);
      await deleteWorkspaceResource(currentUri);
      await expectNoAureliaProblems(currentUri, "the deleted URI");

      await vscode.workspace.fs.writeFile(currentUri, retainedTemplate);
      await showDocument(currentUri);
      await expectAureliaProblem(currentUri, diagnosticMarker, "the recreated current URI");

      await vscode.workspace.fs.writeFile(configUri, Buffer.from(JSON.stringify({
        version: 1,
        authoredSources: { excludedRoots: [`src/${renamedDirectory}`] },
      }), "utf8"));
      await expectNoAureliaProblems(currentUri, "the configuration-excluded URI");

      await vscode.workspace.fs.writeFile(configUri, originalConfiguration);
      await expectAureliaProblem(currentUri, diagnosticMarker, "the configuration-readmitted URI");

      await activation.update("activationMode", "off", vscode.ConfigurationTarget.WorkspaceFolder);
      await expectNoAureliaProblems(currentUri, "the retired-session URI");

      await activation.update("activationMode", "on", vscode.ConfigurationTarget.WorkspaceFolder);
      await showDocument(currentUri);
      await expectAureliaProblem(currentUri, diagnosticMarker, "the replacement-session URI");

      const primaryFolder = exactWorkspaceFolder(workspaceUri);
      await updateWorkspaceFoldersAndWait(primaryFolder.index, 1);
      primaryFolderRemoved = true;
      await expectNoAureliaProblems(currentUri, "the retired-workspace URI");

      await updateWorkspaceFoldersAndWait(primaryFolder.index, 0, {
        uri: workspaceUri,
        name: primaryFolder.name,
      });
      primaryFolderRemoved = false;
      await showDocument(currentUri);
      await expectAureliaProblem(currentUri, diagnosticMarker, "the re-added workspace URI");
      await expectAllRetiredUrisAbsent(retiredUris.values(), "the final cumulative retired-URI sweep");
    } finally {
      if (primaryFolderRemoved) {
        const insertionIndex = vscode.workspace.workspaceFolders?.length ?? 0;
        await updateWorkspaceFoldersAndWait(insertionIndex, 0, {
          uri: workspaceUri,
          name: path.basename(aureliaWorkspace),
        });
      }
      await vscode.workspace.fs.writeFile(configUri, originalConfiguration);
      await activation.update(
        "activationMode",
        originalActivationMode,
        vscode.ConfigurationTarget.WorkspaceFolder,
      );
      await deleteWorkspaceDirectoryIfPresent(
        vscode.Uri.joinPath(workspaceUri, "src", initialDirectory),
      );
      await deleteWorkspaceDirectoryIfPresent(
        vscode.Uri.joinPath(workspaceUri, "src", renamedDirectory),
      );
    }
  });
});

// A folder event or even its first diagnostics can precede completion of
// the multi-root add. Don't let a config write supersede fixture setup.
async function addAdmittedWorkspace(uri) {
  const channel = "aurelia-ls:extension-host-observation";
  let observe;
  const admitted = new Promise(resolve => {
    observe = event => {
      if (event.source === "workspace-lifecycle" && event.phase === "admitted"
        && event.workspaceUri === uri.toString()) resolve(event);
    };
  });
  process.on(channel, observe);
  let timer;
  try {
    await updateWorkspaceFoldersAndWait(vscode.workspace.workspaceFolders.length, 0, {
      uri, name: "hello-world-secondary",
    });
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("No completed workspace admission for " + uri)), 60_000);
    });
    const event = await Promise.race([admitted, deadline]);
    console.log("[aurelia-admitted]", JSON.stringify(event));
  } finally {
    clearTimeout(timer);
    process.off(channel, observe);
  }
}

async function passiveDiskChanges(root, config, admitted, target, peer) {
  const uri = target.uri.toString();
  const projectPath = path.relative(root, target.uri.fsPath).split(path.sep).join("/");
  const excluded = JSON.stringify({ version: 1, authoredSources: { excludedRoots: [path.posix.dirname(projectPath)] } });
  const repaired = target.source.replace("existing = 1", "greeting = 'hello'");
  assert.notStrictEqual(repaired, target.source);
  const full = expectedRows(target.html, "greeting", "nativeOnly");
  const sentinel = expectedRows(target.html, "nativeOnly");
  const sibling = expectedRows(peer.html, "greeting", "peerSentinel");
  const rows = document => diagnosticRows(document, aureliaDiagnostics(document.uri));
  const closed = new Set([config, target.model, peer.model].map(file => vscode.Uri.file(file).toString()));
  // Establish the foreground window before it has two editor groups. Switching
  // groups in a background workbench can leave the peer and target both
  // claiming Monaco text focus, even with the right activeTextEditor.
  const page = await connectEditorUi();
  await page.bringToFront();
  await page.waitForFunction(() => document.hasFocus());
  const peerDocument = await showDocument(peer.uri);
  await expectAureliaProblem(peer.uri, "peerSentinel", "the independent peer");
  assert.deepStrictEqual(rows(peerDocument), sibling);
  const events = [];
  const stop = observeWorker(vscode, uri, events);
  const subscriptions = [];
  try {
    subscriptions.push(vscode.workspace.onDidOpenTextDocument(document => {
      if (closed.has(document.uri.toString())) events.push({ phase: "invalid", reason: "closed input opened" });
    }));
    subscriptions.push(vscode.languages.onDidChangeDiagnostics(event => {
      if (event.uris.some(candidate => candidate.toString() === uri)) {
        const current = vscode.workspace.textDocuments.find(open => open.uri.toString() === uri);
        if (current) events.push({ phase: "collection", rows: rows(current) });
      }
      if (event.uris.some(candidate => candidate.toString() === peer.uri.toString())
        && !isDeepStrictEqual(rows(peerDocument), sibling)) {
        events.push({ phase: "invalid", reason: "peer diagnostics changed", rows: rows(peerDocument) });
      }
    }));
    const document = await vscode.workspace.openTextDocument(target.uri);
    const editor = await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: false });
    const version = document.version;
    subscriptions.push(vscode.window.onDidChangeActiveTextEditor(active => {
      if (active?.document !== document) events.push({ phase: "invalid", reason: "active editor changed" });
    }));
    const checkViews = () => {
      assert.strictEqual(vscode.window.activeTextEditor?.document, document);
      assert.strictEqual(document.version, version);
      for (const [view, html] of [[document, target.html], [peerDocument, peer.html]]) {
        assert(vscode.window.visibleTextEditors.some(editor => editor.document === view));
        assert(!view.isDirty && !view.isClosed);
        assert.strictEqual(view.getText(), html);
        assert.strictEqual(fs.readFileSync(view.uri.fsPath, "utf8"), html);
      }
      assert(!vscode.workspace.textDocuments.some(open => closed.has(open.uri.toString())));
      assert.deepStrictEqual(rows(peerDocument), sibling);
    };

    async function settle(label, start, expected, file, undoFrom) {
      const first = rows(document);
      const owners = expected.length ? [projectPath] : [];
      const input = file ? vscode.Uri.file(file).toString() : null;
      const retained = file === target.model ? sentinel[0] : null;
      const options = { start, input, uri, version: document.version, owners, expected, retained, undoFrom };
      const deadline = Date.now() + 60_000;
      let stable;
      while (Date.now() < deadline) {
        const proof = passiveSettlement(events, options);
        const current = rows(document);
        if (proof && isDeepStrictEqual(current, expected)) {
          // A pull can start and finish between observations, without
          // changing the collection. Wait out the latest receipt too.
          if (!stable || !isDeepStrictEqual(stable.proof, proof)) stable = { proof, since: Date.now() };
          if (Date.now() - stable.since >= 600) {
            assert.strictEqual(document.version, proof.version);
            console.log("[aurelia-passive]", JSON.stringify({ label, uri, first, proof, current, events: events.slice(start) }));
            return;
          }
        } else {
          stable = undefined;
        }
        await waitForDiagnosticChangeOrDelay(target.uri, 100);
      }
      assert.fail(`No passive settlement: ${JSON.stringify({ label, first, expected, last: rows(document) })}`);
    }

    // Only the filesystem writer changes the inputs. Do not select, query
    // ownership, hover, execute a provider, save, reopen or force refresh.
    async function external(label, file, content, expected) {
      checkViews();
      const start = events.length;
      fs.writeFileSync(file, content);
      await settle(label, start, expected, file);
      checkViews();
      assert.strictEqual(fs.readFileSync(file, "utf8"), content);
    }
    await settle("baseline", 0, full);
    await external("owner repair", target.model, repaired, sentinel);
    await external("owner restored", target.model, target.source, full);
    await external("project exclusion", config, excluded, []);
    await external("membership restored", config, admitted, full);

    // Separate position control, not a rename-provider or F2 claim. Undo
    // puts the old range back in the right place, so verify before Undo.
    // Enter and undo one character in the same foreground editor. Focusing
    // a background model only at Undo left the shortcut's recipient unclear.
    const range = new vscode.Selection(document.positionAt(full[0].start), document.positionAt(full[0].end));
    editor.selection = range;
    await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
    await page.bringToFront();
    const targetEditor = page.locator(
      '.part.editor .editor-group-container.active .monaco-editor[data-uri="' + uri + '"]:visible',
    );
    const carrier = targetEditor.locator(".native-edit-context, textarea.inputarea");
    await carrier.focus();
    const requireTemplateFocus = async () => {
      await page.waitForFunction(uri => {
        const input = document.activeElement;
        return document.hasFocus() && input?.matches(".native-edit-context, textarea.inputarea")
          && input.closest(".monaco-editor.focused")?.getAttribute("data-uri") === uri;
      }, uri, { timeout: 10_000 });
      const focused = await page.locator(".monaco-editor.focused").evaluateAll(editors =>
        editors.map(editor => editor.getAttribute("data-uri")));
      assert.deepStrictEqual(focused, [uri], "Expected only the target template to claim keyboard focus");
      assert.strictEqual(vscode.window.activeTextEditor?.document, document);
    };
    await requireTemplateFocus();
    checkViews();
    const start = events.length;
    const changed = target.html.replace("greeting", "s");
    await page.keyboard.press("s");
    await waitFor(() => document.version > version, "Expected the shortened name in the active template");
    assert.strictEqual(document.version, version + 1);
    assert.strictEqual(document.getText(), changed);
    await settle("shorter edit", start, expectedRows(changed, "s", "nativeOnly"));
    assert(document.isDirty);
    assert.strictEqual(fs.readFileSync(target.uri.fsPath, "utf8"), target.html);
    const undo = events.length;
    const undoFrom = document.version;
    const sample = () => ({
      version: document.version, active: vscode.window.activeTextEditor?.document === document,
      windowFocused: vscode.window.state.focused, restored: document.getText() === target.html,
      dirty: document.isDirty, rows: rows(document),
    });
    events.push({ phase: "before-undo", ...sample() });
    await requireTemplateFocus();
    const listener = vscode.workspace.onDidChangeTextDocument(event => {
      if (!event.contentChanges.length) return;
      const isUndo = event.reason === vscode.TextDocumentChangeReason.Undo;
      if (event.document !== document && !isUndo) return;
      events.push({ phase: "undo-change", undo: isUndo, target: event.document === document, ...sample() });
    });
    try {
      assert.strictEqual(vscode.window.activeTextEditor?.document, document);
      assert.strictEqual(document.version, undoFrom);
      assert.strictEqual(document.getText(), changed);
      const probe = await carrier.evaluateHandle(observeUndoKey);
      let keys;
      try {
        await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
        events.push({ phase: "undo-return", ...sample() });
      } finally {
        keys = await probe.evaluate(stop => stop()).finally(() => probe.dispose());
      }
      events.push({ phase: "undo-key", keys });
      assert.strictEqual(keys.length, 1, "Expected one Undo keypress");
      assert(keys[0].target && keys[0].focused && keys[0].trusted, "Undo keypress did not reach the active template");
      await settle("undo", undo, full, undefined, undoFrom);
      assert.strictEqual(document.getText(), target.html);
      assert.strictEqual(fs.readFileSync(target.uri.fsPath, "utf8"), target.html);
    } finally {
      listener.dispose();
    }
  } catch (error) {
    console.error("[aurelia-passive] incomplete", JSON.stringify(events.slice(-40)));
    throw error;
  } finally {
    stop();
    for (const subscription of subscriptions) subscription.dispose();
  }
}

// Runs in the private workbench. Return only routing facts, never text or other keys.
function observeUndoKey(input) {
  const keys = [];
  function observe(event) {
    if (event.key.toLowerCase() !== "z" || !(event.ctrlKey || event.metaKey)) return;
    keys.push({ event, target: event.target === input, focused: document.hasFocus() });
  }
  document.addEventListener("keydown", observe, true);
  return () => {
    document.removeEventListener("keydown", observe, true);
    return keys.map(({ event, target, focused }) => ({
      target, focused, trusted: event.isTrusted, handled: event.defaultPrevented,
    }));
  };
}

function viewModelText(templateName) {
  return [
    "import { customElement } from 'aurelia';",
    `import template from './${templateName}';`,
    "@customElement({ name: 'diagnostic-lifecycle-card', template })",
    "export class DiagnosticLifecycleCard { existing = 1; }",
    "",
  ].join("\n");
}

function templateText() {
  return `<template>\${${diagnosticMarker}}</template>\n`;
}

async function rewriteViewModelTemplateImport(viewModelUri, templateName) {
  await vscode.workspace.fs.writeFile(
    viewModelUri,
    Buffer.from(viewModelText(templateName), "utf8"),
  );
}

async function showDocument(uri) {
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document, { preview: false });
  return document;
}

async function renameWorkspaceResource(oldUri, newUri) {
  const edit = new vscode.WorkspaceEdit();
  edit.renameFile(oldUri, newUri, { overwrite: false, ignoreIfExists: false });
  assert.strictEqual(
    await vscode.workspace.applyEdit(edit),
    true,
    `Expected workspace rename ${oldUri.toString()} -> ${newUri.toString()} to apply.`,
  );
}

async function deleteWorkspaceResource(uri) {
  const files = vscode.workspace.getConfiguration("files", uri);
  assert.strictEqual(files.inspect("enableTrash")?.workspaceValue, false,
    "The disposable product-support workspace must not require a system recycle bin.");
  assert.strictEqual(files.get("enableTrash"), false);
  const edit = new vscode.WorkspaceEdit();
  edit.deleteFile(uri, { recursive: false, ignoreIfNotExists: false });
  assert.strictEqual(
    await vscode.workspace.applyEdit(edit),
    true,
    `Expected workspace delete ${uri.toString()} to apply.`,
  );
}

async function deleteWorkspaceDirectoryIfPresent(uri) {
  try {
    await vscode.workspace.fs.stat(uri);
  } catch (error) {
    if (error?.code === "FileNotFound") return;
    throw error;
  }
  await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: false });
}

async function expectAureliaProblem(uri, marker, label, timeoutMilliseconds = 60_000) {
  const diagnostics = await waitForAureliaDiagnostics(
    uri,
    (rows) => rows.some((diagnostic) => diagnostic.message.includes(marker)),
    `${label} should publish an Aurelia diagnostic containing ${marker}`,
    timeoutMilliseconds,
  );
  assert(
    diagnostics.some((diagnostic) => diagnostic.message.includes(marker)),
    `${label} did not contain ${marker}: ${describeDiagnostics(diagnostics)}`,
  );
}

async function expectNoAureliaProblems(uri, label) {
  const diagnostics = await waitForAureliaDiagnostics(
    uri,
    (rows) => rows.length === 0,
    `${label} should reach an explicit zero/absent Aurelia collection`,
  );
  assert.deepStrictEqual(diagnostics, [], `${label} retained Aurelia Problems.`);
  await assertAureliaDiagnosticsRemainAbsent(uri, label, 600);
}

async function expectAllRetiredUrisAbsent(uris, label) {
  for (const uri of uris) {
    await expectNoAureliaProblems(uri, `${label}: ${uri.toString()}`);
  }
}

async function waitForAureliaDiagnostics(uri, accept, message, timeoutMilliseconds = 60_000) {
  const deadline = Date.now() + timeoutMilliseconds;
  let latest = aureliaDiagnostics(uri);
  while (!accept(latest)) {
    if (Date.now() >= deadline) {
      assert.fail(`${message}; latest=${describeDiagnostics(latest)}`);
    }
    await waitForDiagnosticChangeOrDelay(uri, Math.min(100, deadline - Date.now()));
    latest = aureliaDiagnostics(uri);
  }
  return latest;
}

async function assertAureliaDiagnosticsRemainAbsent(uri, label, durationMilliseconds) {
  const deadline = Date.now() + durationMilliseconds;
  while (Date.now() < deadline) {
    await waitForDiagnosticChangeOrDelay(uri, Math.min(100, deadline - Date.now()));
    const rows = aureliaDiagnostics(uri);
    assert.deepStrictEqual(
      rows,
      [],
      `${label} republished an Aurelia Problem after reaching zero: ${describeDiagnostics(rows)}`,
    );
  }
}

function waitForDiagnosticChangeOrDelay(uri, timeoutMilliseconds) {
  return new Promise((resolve) => {
    let settled = false;
    const subscription = vscode.languages.onDidChangeDiagnostics((event) => {
      if (!event.uris.some((candidate) => candidate.toString() === uri.toString())) return;
      settle();
    });
    const timer = setTimeout(settle, Math.max(1, timeoutMilliseconds));
    function settle() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      subscription.dispose();
      resolve();
    }
  });
}

function aureliaDiagnostics(uri) {
  return vscode.languages.getDiagnostics(uri).filter((diagnostic) =>
    typeof diagnostic.source === "string"
    && diagnostic.source.toLowerCase() === "aurelia"
  );
}

function describeDiagnostics(diagnostics) {
  return JSON.stringify(diagnostics.map((diagnostic) => ({
    source: diagnostic.source,
    code: diagnostic.code,
    message: diagnostic.message,
  })));
}

function exactWorkspaceFolder(uri) {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const folder = folders.find((candidate) => candidate.uri.toString() === uri.toString());
  assert(folder, `Expected workspace folder ${uri.toString()}.`);
  return folder;
}

async function updateWorkspaceFoldersAndWait(start, deleteCount, ...foldersToAdd) {
  const changed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      subscription.dispose();
      reject(new Error("Timed out waiting for the workspace-folder lifecycle event."));
    }, 60_000);
    const subscription = vscode.workspace.onDidChangeWorkspaceFolders((event) => {
      clearTimeout(timer);
      subscription.dispose();
      resolve(event);
    });
  });
  assert.strictEqual(
    vscode.workspace.updateWorkspaceFolders(start, deleteCount, ...foldersToAdd),
    true,
    "Expected the workspace-folder update to be accepted.",
  );
  await changed;
}

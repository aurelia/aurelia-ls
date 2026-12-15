const { Worker } = require("node:worker_threads");

// Observe the attempt that is already in progress. Never ask a provider to
// explain the failure: even an extra read can refresh the evidence at issue.
function observeF2Attempt(vscode, targetMode, relativePath, captureStage) {
  const events = [];
  const documents = new WeakMap();
  const pending = new Map();
  const affected = ["src/my-app.html", "src/my-app.ts"];
  let ordinal = 0;
  let worker;
  let ui;

  function describe(document) {
    if (!document) return null;
    if (!documents.has(document)) documents.set(document, ++ordinal);
    return {
      id: documents.get(document), file: relativePath(document.uri),
      language: document.languageId, version: document.version,
      closed: document.isClosed, dirty: document.isDirty,
    };
  }
  function record(phase, document, detail) {
    if (affected.includes(relativePath(document.uri))) {
      events.push({ phase, ...describe(document), ...detail });
    }
  }
  function checkpoint(phase, detail) {
    const active = vscode.window.activeTextEditor;
    events.push({
      phase, ...detail, active: describe(active?.document), cursor: active?.selection.active,
      models: vscode.workspace.textDocuments.filter(d => affected.includes(relativePath(d.uri))).map(describe),
    });
  }
  const subscriptions = [
    vscode.workspace.onDidOpenTextDocument(doc => record("open", doc)),
    vscode.workspace.onDidCloseTextDocument(doc => record("close", doc)),
    vscode.workspace.onDidSaveTextDocument(doc => record("save", doc)),
    vscode.workspace.onDidChangeTextDocument(event => record("change", event.document, {
      changes: event.contentChanges.length, reason: event.reason,
    })),
    vscode.window.onDidChangeActiveTextEditor(editor => events.push({ phase: "active", active: describe(editor?.document) })),
  ];

  // VS Code can close/reopen a hidden script at the same version. Record
  // requests in that gap as well as the actual preparation and replay.
  const original = Worker.prototype.postMessage;
  function receive(message) {
    if (message?.method === "aurelia/analysisChanged") {
      events.push({ phase: "analysis", kind: message.params.changeKind });
    }
    if (message?.method != null || !pending.has(message?.id)) return;
    const request = pending.get(message.id);
    pending.delete(message.id);
    const result = message.result;
    events.push({
      phase: "reply", ...request, errorCode: message.error?.code,
      templateOwned: result?.templateOwned, placeholder: result?.placeholder,
      edits: request.method === "textDocument/rename" ? result?.documentChanges?.map(change => change.edits?.length) : undefined,
      noResult: result == null,
    });
  }
  Worker.prototype.postMessage = function(message, ...rest) {
    const method = message?.method;
    const params = message?.params;
    const uri = params?.textDocument?.uri ?? params?.uri;
    const file = typeof uri === "string" && uri.startsWith("file:") ? relativePath(vscode.Uri.parse(uri)) : null;
    if (worker === this && method === "workspace/didChangeWatchedFiles") {
      for (const change of params.changes) {
        const path = relativePath(vscode.Uri.parse(change.uri));
        if (affected.includes(path)) events.push({ phase: "watch", file: path, type: change.type });
      }
    }
    if (affected.includes(file) || (worker === this && method === "aurelia/getRelatedFileSources")) {
      if (worker !== this) {
        worker?.off("message", receive);
        pending.clear();
        worker = this;
        worker.prependListener("message", receive);
      }
      const request = { method, file, id: message.id, thread: worker.threadId };
      if (message.id != null) pending.set(message.id, request);
      if (method === "textDocument/prepareRename" || method === "textDocument/rename") {
        checkpoint("request", { ...request, position: params.position, newName: params.newName });
      } else {
        const document = params?.textDocument;
        events.push({ phase: "wire", ...request, version: document?.version, language: document?.languageId });
      }
    }
    return original.call(this, message, ...rest);
  };
  return {
    targetMode,
    checkpoint,
    stage(phase) {
      const { files, exactTokenTotals } = captureStage(phase);
      checkpoint(phase, { exactTokenTotals, files: Object.fromEntries(affected.map(file => [file, files[file]])) });
    },
    watch(handle) { ui = handle; },
    async finish(state) {
      Worker.prototype.postMessage = original;
      worker?.off("message", receive);
      for (const subscription of subscriptions) subscription.dispose();
      const receipt = { schemaVersion: "aurelia-real-f2-attempt/1", vscodeVersion: vscode.version, targetMode, state, events };
      if (ui) {
        try {
          receipt.ui = await ui.evaluate(observer => observer.stop());
        } catch (error) {
          receipt.uiError = String(error);
        } finally {
          await ui.dispose().catch(() => {});
        }
      }
      return receipt;
    },
  };
}

// Runs in the renderer at the existing focus boundary. Keep pre-existing
// messages separate: an old warning is not evidence of a new refusal.
function observeFocusedRename() {
  if (!document.activeElement?.matches(".native-edit-context, textarea.inputarea")) return false;
  const feedback = [];
  let step = "before-key";
  function sample() {
    const messages = [...document.querySelectorAll(".notifications-toasts .notification-list-item-message")]
      .filter(node => node.getClientRects().length > 0)
      .map(node => node.innerText.slice(0, 500))
      .filter(text => /rename|no edits|stale|Aurelia/i.test(text));
    if (feedback.length < 20 && JSON.stringify(messages) !== JSON.stringify(feedback.at(-1)?.messages)) {
      feedback.push({ step, messages });
    }
  }
  const keys = [];
  function keydown(event) {
    if (event.key !== "F2" && event.key !== "Enter") return;
    step = event.key;
    const target = event.target;
    keys.push({ key: step, element: target.nodeName, className: target.className,
      value: target.closest(".rename-box") ? target.value : undefined });
  }
  const observer = new MutationObserver(sample);
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  document.addEventListener("keydown", keydown, true);
  sample();
  return {
    stop() {
      observer.disconnect();
      document.removeEventListener("keydown", keydown, true);
      sample();
      return { keys, feedback };
    },
  };
}

module.exports = { observeF2Attempt, observeFocusedRename };

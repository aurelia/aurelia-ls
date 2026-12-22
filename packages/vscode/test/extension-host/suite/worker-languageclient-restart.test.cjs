/* global suite, test */

const assert = require("assert");
const { readFileSync, writeFileSync } = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { Worker } = require("worker_threads");
const vscode = require("vscode");
const { LanguageClient, State } = require("vscode-languageclient/node");

const workerFixture = path.resolve(
  __dirname,
  "../../fixtures/language-client-restart-worker.mjs",
);
const transportModuleUrl = pathToFileURL(path.resolve(
  requiredEnvironment("AURELIA_LS_EXTENSION_HOST_HARNESS_ROOT"),
  "out/worker-transport.js",
));
const aureliaWorkspace = process.env.AURELIA_LS_EXTENSION_HOST_WORKSPACE;
const extensionId = "AureliaEffect.aurelia-2";
const extensionHostObservationEvent = "aurelia-ls:extension-host-observation";
const workerRestartHostControlEvent = "aurelia-ls:worker-restart-host-control";
const workerRestartHostControlSchema = "aurelia-worker-restart-host-control/1";

if (!aureliaWorkspace) {
  throw new Error("AURELIA_LS_EXTENSION_HOST_WORKSPACE is required.");
}

function requiredEnvironment(name) {
  const value = process.env[name];
  if (typeof value !== "string" || value.length === 0) throw new Error(`${name} is required.`);
  return value;
}
if (process.env.AURELIA_LS_WORKER_RESTART_HOST_ACCEPTANCE !== "1") {
  throw new Error("Worker lifecycle requires its exact host-acceptance gate.");
}

suite("Worker LanguageClient restart", () => {
  test("automatically replaces an abnormally exited Worker", async () => {
    const {
      createWorkerCancellationStrategy,
      createWorkerMessageTransports,
    } = await import(transportModuleUrl.href);
    const transportEvents = [];
    const stateChanges = [];
    let launches = 0;

    const client = new LanguageClient(
      "aurelia-worker-restart-witness",
      "Aurelia Worker Restart Witness",
      () => {
        const launch = ++launches;
        return Promise.resolve(createWorkerMessageTransports(workerFixture, {
          createWorker: () => new Worker(workerFixture, {
            stdout: true,
            stderr: true,
            workerData: { launch },
          }),
          onEvent: (event) => transportEvents.push({ launch, event }),
        }));
      },
      {
        documentSelector: [],
        connectionOptions: {
          cancellationStrategy: createWorkerCancellationStrategy(),
          maxRestartCount: 1,
        },
      },
    );
    const stateSubscription = client.onDidChangeState((event) => stateChanges.push(event));

    try {
      await client.start();
      assert.deepStrictEqual(await client.sendRequest("test/workerIdentity"), { launch: 1 });
      assert.strictEqual(launches, 1);

      const changesBeforeCrash = stateChanges.length;
      await client.sendNotification("test/crashWorker");
      await waitFor(
        () => launches === 2 && client.state === State.Running,
        "vscode-languageclient should create and initialize a replacement Worker",
      );

      assert.deepStrictEqual(await client.sendRequest("test/workerIdentity"), { launch: 2 });
      assert(transportEvents.some(({ launch, event }) => launch === 1 && event.type === "error"));
      assert(transportEvents.some(({ launch, event }) => (
        launch === 1 && event.type === "exit" && event.code !== 0
      )));
      assert(stateChanges.slice(changesBeforeCrash).some(({ newState }) => newState === State.Stopped));
      assert(stateChanges.slice(changesBeforeCrash).some(({ newState }) => newState === State.Starting));
      assert.strictEqual(client.state, State.Running);
    } finally {
      stateSubscription.dispose();
      await client.stop();
    }
  });

  // Run this before intentionally crashing the product Worker: a lost connection
  // is a different legitimate first failure and must not overwrite this evidence.
  test("reports the first diagnostic fault without private text and waits for a current recovery", async function() {
    this.timeout(180_000);
    await vscode.extensions.getExtension(extensionId).activate();
    const target = await vscode.workspace.openTextDocument(path.join(aureliaWorkspace, "src/my-app.html"));
    const neighbor = await vscode.workspace.openTextDocument(path.join(aureliaWorkspace, "src/components/product-card.html"));
    await vscode.window.showTextDocument(neighbor, { viewColumn: vscode.ViewColumn.Two, preview: false });
    // The SDK can pull for a visible editor before its workspace session is published.
    const workspaceKey = vscode.Uri.file(aureliaWorkspace).toString();
    let publishedIncarnation;
    const observeTarget = event => {
      if (vscode.window.activeTextEditor?.document === target && isOwnedTemplateContext(event, workspaceKey, 1)) {
        publishedIncarnation = event.incarnation;
      }
    };
    process.on(extensionHostObservationEvent, observeTarget);
    try {
      await vscode.window.showTextDocument(target, { viewColumn: vscode.ViewColumn.One, preview: false });
      await waitFor(() => publishedIncarnation != null, "published ownership of the diagnostic target", 60_000);
    } finally {
      process.removeListener(extensionHostObservationEvent, observeTarget);
    }
    assert(!target.isDirty && !neighbor.isDirty);
    const replaceMember = (edit, document, from, to) => {
      const offset = document.getText().indexOf("${" + from + "}");
      assert.notStrictEqual(offset, -1, `Expected interpolation for ${from} in ${document.fileName}`);
      const range = new vscode.Range(document.positionAt(offset + 2), document.positionAt(offset + 2 + from.length));
      edit.replace(document.uri, range, to);
    };
    const hasProblem = (document, token) => aureliaDiagnostics(document).some(diagnostic =>
      diagnosticCode(diagnostic) === "missing-expression-member" && document.getText(diagnostic.range) === token
      && diagnostic.message.includes(token));
    const send = Worker.prototype.postMessage;
    let injectedVersion;
    const canaries = [
      "CobaltJetty42", "TinySecret", "private.example", "Bearer a.b.c", "<b>quay</b>", "NoticesTable",
    ];
    const failure = `CobaltJetty42 https://private.example/callback?token=TinySecret Authorization: Bearer a.b.c <b>quay</b> NoticesTable ${target.fileName}`;
    try {
      const baseline = new vscode.WorkspaceEdit();
      replaceMember(baseline, target, "heading", "baselineDiagnosticMember");
      assert(await vscode.workspace.applyEdit(baseline));
      await waitFor(() => hasProblem(target, "baselineDiagnosticMember"), "initial authored diagnostic", 60_000);

      // Pull params have no version. A refresh for the baseline can still arrive during
      // applyEdit, so only inject after the same Worker receives the failed edit's didChange.
      const baselineVersion = target.version;
      const synchronized = new WeakMap();
      Worker.prototype.postMessage = function(message, ...rest) {
        const document = message?.params?.textDocument;
        const matches = typeof document?.uri === "string" && vscode.Uri.parse(document.uri).toString() === target.uri.toString();
        if (matches && message.method === "textDocument/didChange") synchronized.set(this, document.version);
        if (matches && message.method === "textDocument/didClose") synchronized.delete(this);
        if (matches && message.method === "textDocument/diagnostic" && message.params.identifier === "aurelia"
          && !target.isClosed && target.version > baselineVersion && synchronized.get(this) === target.version
          && target.getText().includes("${failedDiagnosticMember}")) {
          const version = target.version;
          Worker.prototype.postMessage = send;
          setImmediate(() => {
            this.emit("message", {
              jsonrpc: "2.0", id: message.id, error: { code: -32603, message: failure },
            });
            injectedVersion = version;
          });
          return;
        }
        return send.call(this, message, ...rest);
      };
      const failed = new vscode.WorkspaceEdit();
      replaceMember(failed, target, "baselineDiagnosticMember", "failedDiagnosticMember");
      assert(await vscode.workspace.applyEdit(failed));
      const failedVersion = target.version;
      await waitFor(() => injectedVersion != null, "one failed pull after synchronizing the failed edit", 30_000);
      assert.strictEqual(injectedVersion, failedVersion);

      await holdDiagnostic(target, "obsoleteRecoveryMember", async received => {
        const superseded = new vscode.WorkspaceEdit();
        replaceMember(superseded, target, "failedDiagnosticMember", "obsoleteRecoveryMember");
        assert(await vscode.workspace.applyEdit(superseded));
        await received();
        const recovery = new vscode.WorkspaceEdit();
        replaceMember(recovery, target, "obsoleteRecoveryMember", "recoveredDiagnosticMember");
        replaceMember(recovery, neighbor, "labelText", "neighborDiagnosticMember");
        assert(await vscode.workspace.applyEdit(recovery));
      });
      await waitFor(() => hasProblem(neighbor, "neighborDiagnosticMember"), "healthy neighboring editor", 30_000);
      await waitFor(() => hasProblem(target, "recoveredDiagnosticMember"), "fresh authored diagnostic after failure", 30_000);
      assert(target.isDirty && neighbor.isDirty && !target.isClosed);
      assert.strictEqual(vscode.window.activeTextEditor.document, target);
      await vscode.commands.executeCommand("aurelia.createSupportReport");
      const report = vscode.window.activeTextEditor.document;
      assert(report.isUntitled && report.languageId === "json");
      try {
        const text = report.getText();
        const parsed = JSON.parse(text);
        const first = parsed.firstDiagnosticFailure;
        assert.strictEqual(first.code, -32603);
        assert.strictEqual(first.incarnation, publishedIncarnation);
        assert.strictEqual(first.documentVersion, failedVersion);
        assert.strictEqual(first.documentId, parsed.workspace.activeDocument.documentId);
        assert.strictEqual(first.workspaceId, parsed.workspace.activeDocument.workspaceId);
        assert.strictEqual(first.nextSuccessfulPull?.documentVersion, target.version,
          "The held result must not qualify as recovery.");
        assert.strictEqual(first.nextSuccessfulPull?.incarnation, first.incarnation);
        assert.strictEqual(first.nextSuccessfulPull?.kind, "full");
        for (const marker of [...canaries, "failedDiagnosticMember", "recoveredDiagnosticMember",
          path.basename(target.fileName), target.uri.toString(), target.fileName, JSON.stringify(target.fileName).slice(1, -1)]) {
          assert(!text.includes(marker), "The report copied private fault, document or path text.");
        }
      } finally {
        if (vscode.window.activeTextEditor?.document === report) {
          await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
        }
      }
    } finally {
      Worker.prototype.postMessage = send;
      for (const document of [target, neighbor]) {
        if (document.isDirty) {
          await vscode.window.showTextDocument(document);
          await vscode.commands.executeCommand("workbench.action.files.revert");
        }
      }
    }
  });

  test("re-proves real extension ownership, inventory, context, and diagnostics after Worker replacement", async function() {
    this.timeout(180_000);
    const observations = [];
    const controlId = "real-aurelia-worker-restart";
    const workspaceKey = vscode.Uri.file(aureliaWorkspace).toString();
    const templatePath = path.join(aureliaWorkspace, "src", "components", "product-card.html");
    const viewModelPath = path.join(aureliaWorkspace, "src", "components", "product-card.ts");
    const originalViewModel = readFileSync(viewModelPath, "utf8");
    const mutatedViewModel = originalViewModel
      .replace(
        "  @bindable selected = false;",
        "  @bindable selected = false;\n  @bindable({ attribute: 'restart-marker' }) restartMarker = '';",
      )
      .replace(
        "  readonly selectionProgressPercent = 40;",
        "  readonly selectionProgressPercentAfterRestart = 40;",
      );
    assert.notStrictEqual(mutatedViewModel, originalViewModel, "restart mutation must change the fixture");
    let mutationCount = 0;
    let mutationError;
    const recordObservation = (event) => {
      if (event == null || typeof event !== "object") return;
      observations.push(event);
      if (
        event.source === "worker-restart-host-control"
        && event.observationId === controlId
        && event.phase === "session-withdrawn"
        && mutationCount === 0
      ) {
        try {
          // The process event is synchronous. This write therefore occurs
          // inside the manager's withdrawn publication, before that stopped
          // state can finish handing control back to LanguageClient restart.
          writeFileSync(viewModelPath, mutatedViewModel);
          mutationCount += 1;
        } catch (error) {
          mutationError = error;
        }
      }
    };
    process.on(extensionHostObservationEvent, recordObservation);

    let document;
    let baselineHover;
    try {
      const extension = vscode.extensions.getExtension(extensionId);
      assert(extension, `Expected extension ${extensionId} in the Extension Development Host.`);
      const exports = await extension.activate();
      assert.strictEqual(extension.packageJSON.api, "none", "the acceptance hook must not add a product API");
      assert.strictEqual(exports, undefined, "extension activation must keep its public export empty");

      document = await vscode.workspace.openTextDocument(vscode.Uri.file(templatePath));
      await vscode.window.showTextDocument(document, { preview: false });
      await waitFor(
        async () => (await hoverMarkdown(document, "selectionProgressPercent")).includes(
          "selectionProgressPercent",
        ),
        "the initial real Aurelia Worker should answer template hover",
        60_000,
      );
      baselineHover = await hoverMarkdown(document, "selectionProgressPercent");
      await waitFor(
        () => observations.some((event) => isOwnedTemplateContext(event, workspaceKey, 1)),
        "the initial manager incarnation should prove active template context",
        60_000,
      );

      const baselineStart = observations.length;
      await vscode.commands.executeCommand("aurelia.refreshResourceExplorer");
      const baseline = await waitForCurrentPublication(
        observations,
        baselineStart,
        "the initial Resource Explorer inventory",
      );
      const baselineNodes = publicationNodes(observations, baseline);
      assert(baselineNodes.some((node) => node.label === "product-card"));
      assert(!baselineNodes.some((node) => String(node.label).includes("restart-marker")));
      assert.strictEqual(
        aureliaDiagnostics(document).some((diagnostic) => diagnosticCode(diagnostic) === "missing-expression-member"),
        false,
        "the baseline owner type should contain selectionProgressPercent",
      );

      const restartStart = observations.length;
      // Start a real review and retire the Worker after computing the index but
      // before delivering it. The abandoned command may not open a stale picker
      // or keep the new session waiting for user interaction.
      await holdWorkerResult(
        document, "aurelia/routerMigrationSites", result => result?.status === "review",
        "the live router review", async received => {
          const pending = vscode.commands.executeCommand("aurelia.reviewRouterMigration");
          await received();
          process.emit(workerRestartHostControlEvent, {
            schemaVersion: workerRestartHostControlSchema,
            action: "crash-active-worker",
            controlId,
            workspaceKey,
          });
          const interrupted = await pending;
          assert.strictEqual(interrupted?.ok, true);
          assert.strictEqual(interrupted.value, false, "an interrupted review must not consume evidence from a retired Worker");
        },
      );
      const withdrawn = await waitForObservation(
        observations,
        restartStart,
        (event) => event.source === "worker-restart-host-control"
          && event.observationId === controlId
          && event.phase === "session-withdrawn",
        "the manager should withdraw the crashed Worker incarnation",
      );
      if (mutationError != null) throw mutationError;
      assert.strictEqual(mutationCount, 1, "the source mutation must occur inside the withdrawal receipt");
      assert.strictEqual(readFileSync(viewModelPath, "utf8"), mutatedViewModel);

      const republished = await waitForObservation(
        observations,
        restartStart,
        (event) => event.source === "worker-restart-host-control"
          && event.observationId === controlId
          && event.phase === "session-republished",
        "the manager should republish the replacement Worker incarnation",
        90_000,
      );
      assert.strictEqual(republished.previousIncarnation, withdrawn.previousIncarnation);
      assert.strictEqual(republished.incarnation, withdrawn.nextIncarnation);
      assert(
        observations.indexOf(withdrawn) < observations.indexOf(republished),
        "session withdrawal must precede replacement publication",
      );

      const withdrawnContext = await waitForObservation(
        observations,
        restartStart,
        (event) => event?.source === "worker-restart-context"
          && event.phase === "context-committed"
          && event.active === false
          && event.documentOwned === false
          && event.templateOwned === false,
        "the withdrawn incarnation should clear active template context",
        90_000,
      );
      const replacementContext = await waitForObservation(
        observations,
        observations.indexOf(republished),
        (event) => isOwnedTemplateContext(event, workspaceKey, republished.incarnation),
        "the replacement incarnation should re-prove active template ownership and context",
        90_000,
      );
      assert(
        observations.indexOf(withdrawnContext) < observations.indexOf(replacementContext),
        "withdrawn context must clear before replacement ownership is re-proved",
      );
      await waitFor(
        () => aureliaDiagnostics(document).some((diagnostic) => (
          diagnosticCode(diagnostic) === "missing-expression-member"
          && diagnostic.message.includes("selectionProgressPercent")
        )),
        "the replacement Worker should repopulate diagnostics from the downtime source mutation",
        90_000,
      );
      await waitFor(
        async () => (await hoverMarkdown(document, "selectionProgressPercent")) !== baselineHover,
        "the replacement Worker should stop serving the retired owner-member hover",
        90_000,
      );

      const replacementInventoryStart = observations.length;
      await vscode.commands.executeCommand("aurelia.refreshResourceExplorer");
      const replacement = await waitForCurrentPublication(
        observations,
        replacementInventoryStart,
        "the replacement Resource Explorer inventory",
      );
      const replacementNodes = publicationNodes(observations, replacement);
      assert(replacementNodes.some((node) => node.label === "product-card"));
      assert(
        replacementNodes.some((node) => String(node.label).includes("restart-marker")),
        `replacement inventory did not publish restart-marker: ${JSON.stringify(replacementNodes)}`,
      );
      assert.notStrictEqual(
        replacement.fingerprint,
        baseline.fingerprint,
        "replacement inventory must carry a new semantic fingerprint",
      );
    } finally {
      writeFileSync(viewModelPath, originalViewModel);
      process.removeListener(extensionHostObservationEvent, recordObservation);
      if (document != null) {
        await waitFor(
          async () => (await hoverMarkdown(document, "selectionProgressPercent")).includes(
            "selectionProgressPercent",
          ),
          "the restored fixture should settle before host shutdown",
          60_000,
        ).catch(() => undefined);
      }
    }
  });

  test("never publishes a held full report over newer template or owner text", async function() {
    this.timeout(180_000);
    await vscode.extensions.getExtension(extensionId).activate();
    const target = await vscode.workspace.openTextDocument(path.join(aureliaWorkspace, "src/my-app.html"));
    const owner = await vscode.workspace.openTextDocument(path.join(aureliaWorkspace, "src/my-app.ts"));
    await vscode.window.showTextDocument(target, { preview: false });
    assert(!target.isDirty && !owner.isDirty);
    const update = async (document, ...pairs) => {
      const edit = new vscode.WorkspaceEdit();
      for (const [from, to] of pairs) {
        const offset = document.getText().indexOf(from);
        assert.notStrictEqual(offset, -1, `Missing ${from} in ${document.fileName}`);
        edit.replace(document.uri, new vscode.Range(document.positionAt(offset), document.positionAt(offset + from.length)), to);
      }
      assert(await vscode.workspace.applyEdit(edit));
    };
    const has = (word) => aureliaDiagnostics(target).some(row =>
      target.getText(row.range) === word && row.message.includes(word));
    const rejected = [];
    let obsolete;
    const changes = vscode.languages.onDidChangeDiagnostics(event => {
      if (obsolete == null || !event.uris.some(uri => uri.toString() === target.uri.toString())) return;
      for (const row of aureliaDiagnostics(target)) {
        if (row.message.includes(obsolete)) rejected.push([target.version, target.getText(row.range), row.message]);
      }
    });
    try {
      await update(target, ["${heading}", "${initialProblem}"]);
      await waitFor(() => has("initialProblem"), "the initial missing member", 60_000);
      await holdDiagnostic(target, "obsoleteName", async received => {
        await update(target, ["initialProblem", "obsoleteName"]);
        await received();
        await update(target, ["obsoleteName", "newestMember"]);
        obsolete = "obsoleteName";
      });
      await waitFor(() => has("newestMember"), "the newest member after a late full report", 30_000);
      await update(target, ["newestMember", "heading"]);
      await waitFor(() => !aureliaDiagnostics(target).some(row => row.message.includes("newestMember")),
        "the template repair", 30_000);

      const version = target.version;
      await holdDiagnostic(target, "heading", async received => {
        await update(owner, ["readonly heading", "readonly hiddenHeading"]);
        await received();
        await update(owner, ["readonly hiddenHeading", "readonly heading"], ["clearSearch()", "otherAction()"]);
        obsolete = "heading";
      });
      await waitFor(() => has("clearSearch"), "the latest owner change under an unchanged cursor", 30_000);
      assert.strictEqual(target.version, version);
      assert.deepStrictEqual(rejected, [], "Problems must not publish the obsolete message even temporarily");
    } finally {
      changes.dispose();
      for (const document of [target, owner]) {
        if (!document.isDirty) continue;
        await vscode.window.showTextDocument(document);
        await vscode.commands.executeCommand("workbench.action.files.revert");
      }
    }
  });
});

function holdDiagnostic(target, member, work) {
  return holdWorkerResult(
    target, "textDocument/diagnostic", result => result?.items?.some(item => item.message.includes(member)),
    `a full report for ${member}`, work,
  );
}

// Delay one genuine Worker result without changing its id, token or payload. Worker request
// ids are connection-local, so never intercept a response from an unrelated Worker.
async function holdWorkerResult(target, method, matches, description, work) {
  const post = Worker.prototype.postMessage;
  const emit = Worker.prototype.emit;
  const pending = new Map();
  let release;
  Worker.prototype.postMessage = function(message, ...rest) {
    if (message?.method === method && (method !== "textDocument/diagnostic" || message.params?.identifier === "aurelia")
      && vscode.Uri.parse(message.params.textDocument?.uri ?? message.params.uri).toString() === target.uri.toString()) {
      pending.set(this, message.id);
    }
    return post.call(this, message, ...rest);
  };
  Worker.prototype.emit = function(event, message, ...rest) {
    if (event === "message" && pending.has(this) && pending.get(this) === message?.id
      && matches(message.result)) {
      release = () => emit.call(this, event, message, ...rest);
      Worker.prototype.postMessage = post;
      Worker.prototype.emit = emit;
      return true;
    }
    return emit.call(this, event, message, ...rest);
  };
  try {
    await work(() => waitFor(() => release != null, description, 30_000));
  } finally {
    Worker.prototype.postMessage = post;
    Worker.prototype.emit = emit;
    release?.();
  }
}

function isOwnedTemplateContext(event, workspaceKey, incarnation) {
  return event?.source === "worker-restart-context"
    && event.phase === "context-committed"
    && event.active === true
    && event.documentOwned === true
    && event.templateOwned === true
    && event.workspaceKey === workspaceKey
    && event.incarnation === incarnation;
}

async function hoverMarkdown(document, token) {
  const offset = document.getText().indexOf(token);
  assert.notStrictEqual(offset, -1, `Expected template token ${token}.`);
  const hovers = await vscode.commands.executeCommand(
    "vscode.executeHoverProvider",
    document.uri,
    document.positionAt(offset + Math.floor(token.length / 2)),
  );
  return (hovers ?? []).flatMap((hover) => hover?.contents ?? []).map((content) => (
    typeof content === "string" ? content : content?.value ?? ""
  )).join("\n");
}

function aureliaDiagnostics(document) {
  return vscode.languages.getDiagnostics(document.uri).filter((diagnostic) => diagnostic.source === "aurelia");
}

function diagnosticCode(diagnostic) {
  return typeof diagnostic.code === "object" ? diagnostic.code?.value ?? null : diagnostic.code ?? null;
}

async function waitForCurrentPublication(observations, start, description) {
  return waitForObservation(
    observations,
    start,
    (event) => event.source === "resource-explorer"
      && event.phase === "publish-complete"
      && event.publicationKind === "current"
      && typeof event.fingerprint === "string"
      && event.fingerprint.length > 0,
    description,
    90_000,
  );
}

function publicationNodes(observations, publication) {
  return observations.filter((event) => event.source === "resource-explorer"
    && event.observationId === publication.observationId
    && event.phase === "publish-node"
    && event.generation === publication.generation
    && event.publicationKind === publication.publicationKind);
}

async function waitForObservation(
  observations,
  start,
  predicate,
  description,
  timeoutMilliseconds = 60_000,
) {
  let matched;
  await waitFor(() => {
    matched = observations.slice(start).find(predicate);
    return matched != null;
  }, description, timeoutMilliseconds);
  return matched;
}

async function waitFor(check, description, timeoutMilliseconds = 10_000) {
  const deadline = Date.now() + timeoutMilliseconds;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

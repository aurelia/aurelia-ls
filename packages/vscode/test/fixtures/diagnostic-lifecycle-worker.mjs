import { setImmediate as nextTurn } from "node:timers/promises";
import { parentPort } from "node:worker_threads";
import { createLanguageServerConnection } from "../../../language-server/out/transport.js";
import { diagnosticRequestFailure } from "../../../language-server/out/diagnostic-failure.js";

if (!parentPort) throw new Error("The diagnostic fixture must run in a Worker");
const connection = createLanguageServerConnection(parentPort);
const entered = Promise.withResolvers();
const outcome = Promise.withResolvers();
const stopping = Promise.withResolvers();
connection.onInitialize(() => ({
  capabilities: {
    diagnosticProvider: { identifier: "aurelia", interFileDependencies: true, workspaceDiagnostics: false },
  },
}));
connection.onRequest("test/entered", () => entered.promise);
connection.onNotification("test/finish", outcome.resolve);
connection.onShutdown(async () => {
  // Let a real failure go on the wire after shutdown starts but before its acknowledgement.
  stopping.resolve();
  await nextTurn();
});
connection.onRequest("textDocument/diagnostic", async ({ textDocument }) => {
  entered.resolve(textDocument.uri);
  switch (await outcome.promise) {
    case "healthy":
      return { kind: "full", resultId: "ok", items: [] };
    case "failure":
      await stopping.promise;
      return diagnosticRequestFailure(new TypeError("synthetic"), "analysis").response;
    case "exit-on-shutdown":
      await stopping.promise;
      process.exit(1);
    case "crash":
      setImmediate(() => { throw new Error("Intentional diagnostic Worker crash"); });
      return new Promise(() => {});
    case "blocked":
      await connection.sendNotification("test/blocked");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
});
connection.listen();

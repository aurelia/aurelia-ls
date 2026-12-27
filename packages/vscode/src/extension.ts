import * as vscode from "vscode";
import { isAdmissionProgress } from "@aurelia-ls/language-server/protocol";
import {
  LanguageClient,
  TransportKind,
  type ServerOptions,
} from "vscode-languageclient/node";
import { ClientApp } from "./app.js";
import {
  AURELIA_LANGUAGE_CLIENT_FORCE_TERMINATE,
  AureliaLanguageClient,
  type LanguageClientFactory,
} from "./client-core.js";
import { DefaultFeatures } from "./features/index.js";
import { registerActivationRename } from "./features/rename/activation-rename.js";
import { ClientLogger } from "./log.js";
import {
  createWorkerCancellationStrategy,
  createWorkerMessageTransports,
  shouldUseWorkerTransport,
} from "./worker-transport.js";
import { createWorkerRestartHostControl } from "./worker-restart-host-control.js";
import { SupportReportService } from "./support-report.js";
import { registerStartupProvider } from "./core/startup-providers.js";

let app: ClientApp | undefined;
let workerRestartHostControl: vscode.Disposable | undefined;
let supportReport: SupportReportService | undefined;

/** VS Code composition root. The extension intentionally exports no product API. */
export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const outputChannel = vscode.window.createOutputChannel("Aurelia LS (Client)", { log: true });
  const logger = new ClientLogger(outputChannel);
  const transportMode = shouldUseWorkerTransport() ? "worker" : "ipc";
  supportReport = new SupportReportService(context, vscode, { transportMode });
  context.subscriptions.push(supportReport.registerCommand());
  const languageClient = new AureliaLanguageClient(logger, vscode, {
    createClient: createLanguageClient(logger.child("worker-transport"), supportReport),
    supportReport,
  });
  supportReport.attachLanguageClient(languageClient);
  app = new ClientApp(context, {
    vscode,
    logger,
    outputChannel,
    languageClient,
    supportReport,
    features: DefaultFeatures,
  });
  const activationRename = registerActivationRename(vscode);
  context.subscriptions.push(activationRename);
  try {
    await app.activate();
    activationRename.finish(app.ctx);
  } catch (error) {
    activationRename.dispose();
    throw error;
  }
  workerRestartHostControl = createWorkerRestartHostControl(languageClient);
}

export async function deactivate(): Promise<void> {
  workerRestartHostControl?.dispose();
  workerRestartHostControl = undefined;
  await app?.deactivate();
  app = undefined;
  supportReport?.dispose();
  supportReport = undefined;
}

class PackagedLanguageClient extends LanguageClient {
  override registerFeature(feature: Parameters<LanguageClient["registerFeature"]>[0]): void {
    super.registerFeature(registerStartupProvider(this, feature));
  }
}

const createLanguageClient = (
  logger: ClientLogger,
  support: SupportReportService,
): LanguageClientFactory => (
  id, name, serverModule, clientOptions, lifecycle,
): LanguageClient => {
  const transportLogger = logger.child("client", { id, name });
  const Client = process.env.AURELIA_LS_SERVER_PATH ? LanguageClient : PackagedLanguageClient;
  if (shouldUseWorkerTransport()) {
    let activeTransport: ReturnType<typeof createWorkerMessageTransports> | null = null;
    const client = new Client(
      id,
      name,
      () => {
        // A LanguageClient can own successive Workers. A forced exit of
        // this transport says nothing about the health of its replacement.
        let forced = false;
        const transport = createWorkerMessageTransports(serverModule, {
          ...(support.requestTimings && process.env.AURELIA_LS_SERVER_PATH == null && { timing: support.requestTimings }),
          onEvent: (event, workerInstance) => {
            const retiring = lifecycle?.isRetiring() ?? false;
            support.recordWorkerTransportEvent({ id, name, workerInstance, retiring }, event);
            switch (event.type) {
              case "progress":
                // Compiler activity can precede the status reply. Generic
                // startup, unrelated output and a retired Worker don't count.
                if (!retiring && activeTransport === transport
                  && isAdmissionProgress(event.progress.snapshot.phase)
                  && event.progress.snapshot.status !== "failed") {
                  lifecycle?.recordSemanticWork();
                }
                break;
              case "online":
                transportLogger.debug("Worker transport is online", { workerInstance });
                break;
              case "stdout":
                transportLogger.debug("Worker stdout", { text: event.text.trimEnd() });
                break;
              case "stderr":
                transportLogger.warn("Worker stderr", { text: event.text.trimEnd() });
                break;
              case "error":
                transportLogger.error("Worker transport failed", undefined, event.error);
                break;
              case "exit":
                if (event.code === 0 || forced) {
                  if (retiring) lifecycle?.recordRetiringWorkerExit();
                  transportLogger.debug("Worker transport exited", { workerInstance, code: event.code, forced });
                } else {
                  transportLogger.warn("Worker transport exited abnormally", { workerInstance, code: event.code });
                }
                break;
              case "force-terminate":
                forced = true;
                transportLogger.warn("Worker transport exceeded its shutdown grace; forcing it to stop.", {
                  workerInstance, retiring, graceMilliseconds: event.graceMilliseconds,
                });
                break;
            }
          },
        });
        activeTransport = transport;
        void transport.exited.finally(() => {
          if (activeTransport === transport) activeTransport = null;
        });
        return Promise.resolve(transport);
      },
      {
        ...clientOptions,
        connectionOptions: {
          ...clientOptions.connectionOptions,
          cancellationStrategy: createWorkerCancellationStrategy(),
        },
      },
    );
    Object.defineProperty(client, AURELIA_LANGUAGE_CLIENT_FORCE_TERMINATE, {
      configurable: false,
      enumerable: false,
      value: async () => activeTransport?.terminate(),
      writable: false,
    });
    return client;
  }

  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    // Port zero asks Node to choose a free inspector port for each workspace
    // session, so multi-root extension debugging cannot collide with itself.
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: { execArgv: ["--inspect=0"] },
    },
  };
  return new Client(id, name, serverOptions, clientOptions);
};

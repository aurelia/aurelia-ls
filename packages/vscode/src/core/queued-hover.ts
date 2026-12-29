import type { Disposable, HoverProvider, TextDocument, WorkspaceFolder } from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import type { VscodeApi } from "../vscode-api.js";
import { TEMPLATE_LANGUAGE_IDS } from "../client-languages.js";
import { AureliaActivationMode, readWorkspaceActivationMode, workspaceFolderContainsUri, workspaceFolderKey } from "../workspace-activation.js";
import { untilContextCancellation } from "./context-readiness.js";
import { onInitialHoverRegistration, startupRegistration, watchStartupGesture } from "./startup-providers.js";

const method = "textDocument/hover";
// Only the gap before SDK registration, never a new workspace admission budget.
const REGISTRATION_WAIT_MS = 6_000;

/** A template gesture may arrive before the first client exists. Permit
 * waiting only for an active, local template with a plausible reason to
 * start. This is not a selector for ownership or evidence to start a client. */
export function reserveActivationHover(vscode: VscodeApi) {
  if (process.env.AURELIA_LS_SERVER_PATH) return;
  try {
    return registerForFocusedTemplate(vscode);
  } catch {
    // This optional head start must not block startup or ordinary SDK registration.
    return;
  }
}

function registerForFocusedTemplate(vscode: VscodeApi) {
  const document = vscode.window.activeTextEditor?.document;
  if (!document || document.isClosed || document.uri.scheme !== "file" || !TEMPLATE_LANGUAGE_IDS.has(document.languageId)) return;
  // Don't select an owner when a nested root and its parent compete.
  const owners = vscode.workspace.workspaceFolders?.filter(folder => workspaceFolderContainsUri(folder, document.uri));
  const folder = owners?.[0];
  if (!folder || owners?.length !== 1) return;
  const mode = readWorkspaceActivationMode(vscode, folder);
  if (mode === AureliaActivationMode.Off) return;
  if (document.languageId === "html" && mode !== AureliaActivationMode.On) {
    // Don't hold a normal HTML hover while Auto searches unrelated projects.
    const sample = document.getText(new vscode.Range(document.positionAt(0), document.positionAt(4096)));
    if (!sample.includes("${") && !sample.includes(".bind=")) return;
  }
  return reserveOpeningHover(vscode, folder, document);
}

/** Only accept a real request delivered before the SDK registers. Never
 * synthesize a gesture or retain a position for another invocation.
 * The SDK still owns admission, conversion, cancellation and delivery. */
function reserveOpeningHover(vscode: VscodeApi, folder: WorkspaceFolder, initial: TextDocument) {
  let complete!: (client: LanguageClient | null) => void;
  const ready = new Promise<LanguageClient | null>(accept => { complete = accept; });
  let active = true;
  let holding = 0;
  let registration: Disposable | undefined;
  let notice: Disposable | undefined;
  const release = () => {
    if (!active && !holding) {
      registration?.dispose();
      registration = undefined;
    }
  };
  const handoff = (client: LanguageClient | null) => {
    if (!active) return;
    active = false;
    notice?.dispose();
    complete(client);
    release();
  };

  const provider: HoverProvider = {
    async provideHover(document, position, token) {
      if (!active || token.isCancellationRequested || document !== initial || document.isClosed
        || !TEMPLATE_LANGUAGE_IDS.has(document.languageId) || vscode.window.activeTextEditor?.document !== document) return;
      const { version, languageId } = document;
      const gesture = watchStartupGesture(vscode, undefined, document, token, undefined);
      if (!gesture) return;
      const live = () => gesture.current() && !document.isClosed && document.version === version
        && document.languageId === languageId && vscode.workspace.textDocuments.includes(document)
        && vscode.window.activeTextEditor?.document === document;
      holding++;
      const timeout = setTimeout(gesture.cancel, REGISTRATION_WAIT_MS);
      let policy: Disposable | undefined;
      let topology: Disposable | undefined;
      try {
        topology = vscode.workspace.onDidChangeWorkspaceFolders(gesture.cancel);
        policy = vscode.workspace.onDidChangeConfiguration(event => {
          if (event.affectsConfiguration("aurelia.routerComparison", document.uri)
            || event.affectsConfiguration("aurelia.activationMode", document.uri)) gesture.cancel();
        });
        const client = await untilContextCancellation(ready, gesture.token).catch(() => null);
        clearTimeout(timeout);
        if (!client || !live()) return;
        const lease = startupRegistration(client, method);
        const sdk = client.getFeature(method).getProvider(document);
        if (!sdk || !lease) return;
        const answer = await sdk.provideHover(document, position, gesture.token);
        return live() && startupRegistration(client, method) === lease ? answer : undefined;
      } finally {
        clearTimeout(timeout);
        topology?.dispose();
        policy?.dispose();
        gesture.dispose();
        holding--;
        release();
      }
    },
  };
  const pattern = new vscode.RelativePattern(folder, "**/*");
  registration = vscode.languages.registerHoverProvider([{ language: initial.languageId, scheme: "file", pattern }], provider);
  return {
    attach(client: LanguageClient, key: string) {
      if (active && !notice && key === workspaceFolderKey(folder)) {
        notice = onInitialHoverRegistration(client, () => handoff(client));
      }
    },
    dispose: () => handoff(null),
  };
}

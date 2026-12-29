import { isDeepStrictEqual } from "node:util";
import type { CancellationToken, CodeAction, Position, TextDocument, Uri } from "vscode";
import type { Middleware } from "vscode-languageclient/node";
import type * as LanguageClientProtocol from "vscode-languageclient/node";
import { CodeActionTriggerKind, LSPErrorCodes, ResponseError, type CodeActionParams, type DocumentDiagnosticReport } from "vscode-languageserver-protocol";
import {
  AureliaProtocolRequest,
  AURELIA_HOVER_POLICY_SCHEMA,
  AURELIA_TEMPLATE_CODE_ACTION_RESOLVE_SCHEMA,
  templateCodeActionResolveRefusalFromData,
  type ActiveNavigationProjection,
  type ActiveFormProjection,
  type HoverPolicy,
  type RelatedFileSourcesParams,
  type TemplateCodeActionResolveRefusalKind,
} from "@aurelia-ls/language-server/protocol";
import {
  emitExtensionHostObservation,
  extensionHostTailObservationEnabled,
  nextExtensionHostObservationId,
} from "./extension-host-observation.js";
import { AureliaCommand } from "./product-contract.js";
import type { ClientLogger } from "./log.js";
import type { SupportReportService } from "./support-report.js";
import { hasSynchronizedLanguage, SCRIPT_LANGUAGE_IDS, TEMPLATE_LANGUAGE_IDS } from "./client-languages.js";
import { EditorReadDelivery, observedDiagnostic } from "./core/editor-read-delivery.js";
import { activeOwnershipRead } from "./core/active-template-ownership.js";
import { startupMember, startupRegistration, watchStartupGesture } from "./core/startup-providers.js";
import { RelatedSourceHandoff } from "./core/related-source-handoff.js";
import type { WatchImpact } from "./core/watch-impact.js";
import { beginReadWait, markReadWithdrawal } from "./core/editor-request-timing.js";
import { discoveryDeadline, EditorReadWindow, isBackgroundRead } from "./core/editor-read-window.js";
import { INITIAL_CONTEXT_READINESS_TIMEOUT_MS, settlesBeforeDeadline, untilContextCancellation } from "./core/context-readiness.js";
import { sameDocumentUri } from "./core/uri-identity.js";
import { unsynchronizedInput } from "./features/project-inputs.js";
import type { VscodeApi } from "./vscode-api.js";
import type { TemplateActivity } from "./template-activity.js";
import type { NativeTypeScriptProblemOwnership } from "./native-typescript-problem-ownership.js";
import {
  globalActivationTopologyOwner,
  readWorkspaceActivationTopology,
} from "./workspace-activation.js";
import {
  assertWorkspaceEditTransactionCurrent,
} from "./workspace-edit-versions.js";

type MiddlewareRawClient = {
    readonly initializeResult?: { readonly capabilities: { readonly experimental?: unknown } };
    sendRequest<T>(method: string, params?: unknown, token?: CancellationToken): Promise<T>;
    code2ProtocolConverter: {
      asCodeActionSync(action: CodeAction): LanguageClientProtocol.CodeAction;
    };
    protocol2CodeConverter: {
      asUri?(uri: string): Uri;
      asCodeAction(action: LanguageClientProtocol.CodeAction, token: CancellationToken): Promise<CodeAction | undefined>;
    };
};

type MiddlewareLanguageClient = {
  readonly client: MiddlewareRawClient | undefined;
  readonly watches?: WatchImpact;
  readonly templateActivity?: TemplateActivity;
  editorInterest?(document: TextDocument): CancellationToken | undefined;
  readonly initialConfirmation?: Promise<boolean> | undefined;
  startingProvider?(document: TextDocument): Promise<boolean> | undefined;
  /** Exact active server-process incarnation for this client and optional source URI. */
  currentIncarnation(client: MiddlewareRawClient, uri?: string): number | null;
};

export function createMiddleware(
  vscode: VscodeApi,
  logger: ClientLogger,
  client: MiddlewareLanguageClient,
  nativeOwnership?: NativeTypeScriptProblemOwnership,
  support?: Pick<SupportReportService, "acceptDiagnosticResult">,
  observeRequest?: Middleware["sendRequest"],
): Middleware {
  // A dependent template can still have the same version when its owner changes.
  // Count this client's synchronized inputs, not all edits in the VS Code window.
  let inputRevision = 0;
  // Only watch-impact receipts can discharge an overlapping file batch.
  // They say nothing about synchronized buffers or global topology changes.
  let outsideWatchBatches = 0;
  const reads = new EditorReadWindow();
  const related = new RelatedSourceHandoff(vscode);
  const providers = providerMiddleware(vscode, client, () => inputRevision, () => outsideWatchBatches, nativeOwnership, support);
  let delivery = new EditorReadDelivery(() => inputRevision, client.watches);
  let connection = client.client;
  let incarnation: number | null = null;
  const currentDelivery = () => {
    const raw = client.client;
    const active = raw ? client.currentIncarnation(raw) : null;
    if (raw !== connection || (active != null && incarnation != null && active !== incarnation)) {
      delivery = new EditorReadDelivery(() => inputRevision, client.watches);
      connection = raw;
    }
    if (active != null) incarnation = active;
    return delivery;
  };
  function forward(document: TextDocument, kind: "open" | "change" | "close", send: () => Promise<void>) {
    const key = document?.uri.toString();
    const raw = client.client;
    // A folder's coarse SDK selector can also match a child workspace.
    if (key && raw && client.currentIncarnation(raw) != null && client.currentIncarnation(raw, key) == null) return send();
    const cleanScript = document?.isDirty === false && SCRIPT_LANGUAGE_IDS.has(document.languageId) ? document : undefined;
    return currentDelivery().forward(key, kind, send, cleanScript);
  }
  function deliver<T>(method: string, document: TextDocument, token: CancellationToken, read: () => T | PromiseLike<T>,
    position?: Position, invoked = false) {
    const key = document.uri.toString();
    // A withdrawn token projection is cancellation, not a successful empty
    // token list. Folding providers can signal non-participation with null.
    const onStale = method === "textDocument/semanticTokens/full"
      ? () => { throw new vscode.CancellationError(); } : undefined;
    const interest = method === "textDocument/hover" || (invoked && TEMPLATE_LANGUAGE_IDS.has(document.languageId))
      ? client.editorInterest?.(document) : undefined;
    const hoverInterest = method === "textDocument/hover" ? interest : undefined;
    const raw = client.client;
    const lease = raw && startupRegistration(raw, method);
    const activeCompletion = invoked && interest && raw && lease
      ? () => !interest.isCancellationRequested && startupRegistration(raw, method) === lease : undefined;
    const capture = () => ({
      ...captureEditorTarget(vscode, client, { textDocument: { uri: key } }, document), onStale, hoverInterest, activeCompletion,
    });
    const target = capture();
    const registration = target.incarnation == null ? lease : undefined;
    const early = registration && TEMPLATE_LANGUAGE_IDS.has(document.languageId)
      && (method === "textDocument/hover" || startupMember(document, position)) ? registration : undefined;
    if (registration?.starting && !early) return Promise.resolve(null);
    const pending = early ? client.startingProvider?.(document) : client.initialConfirmation;
    const gesture = pending && early ? watchStartupGesture(vscode, early, document, token, hoverInterest) : undefined;
    let endHover: (() => void) | undefined;
    let currentForPreview = target.current;
    if (early && gesture && raw) {
      currentForPreview = () => target.sameBuffer() && startupRegistration(raw, method) === early;
    }
    const confirm = target.incarnation == null && pending ? async () => {
      const stop = beginReadWait("confirmation");
      try {
        if (early && !gesture) return null;
        const accepted = await untilContextCancellation(pending, gesture?.token ?? token).catch(() => false);
        if (!accepted || !target.sameBuffer()) return null;
        const live = capture();
        const current = () => live.current() && (!gesture || gesture.current());
        currentForPreview = current;
        if (hoverInterest) endHover = client.templateActivity?.hover(document, gesture?.token ?? token, hoverInterest, current);
        return { ...live, key, current };
      } finally {
        stop?.();
      }
    } : undefined;
    if (!confirm && !target.current()) {
      markReadWithdrawal(target.retired() ? "session" : "presentation");
      if (onStale && !token?.isCancellationRequested) return Promise.reject(new vscode.CancellationError());
      return Promise.resolve(null);
    }
    if (!confirm && hoverInterest) endHover = client.templateActivity?.hover(document, token, hoverInterest, target.current);
    const result = currentDelivery().read(method, { ...target, key }, token, read, confirm);
    // Observe the whole invocation, not individual retries. Return the original
    // promise without an extra async step after delivery's final currency check.
    if (hoverInterest) {
      const activity = client.templateActivity;
      // The authoritative read has already started. This observer is not
      // part of its request, converter, result or acknowledgement path.
      const endPreview = activity && position && (!confirm || gesture)
        ? activity.preview.begin(document, position, gesture?.token ?? token, hoverInterest,
          () => currentForPreview(), activity.showPreview)
        : undefined;
      const finish = () => { endHover?.(); endPreview?.(); };
      void result.then(finish, finish);
    }
    if (gesture) void result.then(gesture.dispose, gesture.dispose);
    return result;
  }
  return {
    ...providers,
    sendRequest: prioritizeEditorReads(vscode, client, reads, related, contextualRequests(vscode, client, currentDelivery, observeRequest)),
    provideHover: (doc, pos, token, next) =>
      reads.run(() => deliver("textDocument/hover", doc, token, () => next(doc, pos, token), pos)),
    provideDefinition: (doc, pos, token, next) =>
      deliver("textDocument/definition", doc, token, () => next(doc, pos, token)),
    provideReferences: (doc, pos, context, token, next) =>
      deliver("textDocument/references", doc, token, () => next(doc, pos, context, token)),
    provideCompletionItem: (doc, pos, context, token, next) =>
      deliver("textDocument/completion", doc, token, () => providers.provideCompletionItem
        ? providers.provideCompletionItem(doc, pos, context, token, next)
        : next(doc, pos, context, token), pos, context.triggerKind === vscode.CompletionTriggerKind?.Invoke),
    provideDocumentHighlights: (doc, pos, token, next) =>
      deliver("textDocument/documentHighlight", doc, token, () => next(doc, pos, token)),
    provideInlayHints: (doc, range, token, next) =>
      deliver("textDocument/inlayHint", doc, token, () => next(doc, range, token)),
    provideFoldingRanges: (doc, context, token, next) =>
      deliver("textDocument/foldingRange", doc, token, () => next(doc, context, token)),
    provideDocumentSemanticTokens: (doc, token, next) =>
      deliver("textDocument/semanticTokens/full", doc, token, () => next(doc, token)),
    didOpen: (document, next) => {
      outsideWatchBatches++;
      // A clean presentation can displace a linked dirty dependency. Directory links
      // preserve the leaf name; use that as a conservative invalidation filter only.
      // Physical identity and overlay authority remain the server's responsibility.
      const leaf = document.uri.path.split("/").at(-1)?.toLowerCase();
      const raw = client.client;
      if (document.isDirty || vscode.workspace.textDocuments.some(open =>
        open !== document && open.isDirty && !open.isClosed
        && open.uri.path.split("/").at(-1)?.toLowerCase() === leaf
        && (!raw || client.currentIncarnation(raw, open.uri.toString()) === client.currentIncarnation(raw, document.uri.toString()))
      )) inputRevision++;
      // Even a clean open can transfer a *newer* disk value during a read.
      // A subsequent watcher can legitimately skip that now-open source.
      return forward(document, "open", () => next(document));
    },
    didChange: (event, next) => {
      if (!event.contentChanges.length) return next(event);
      outsideWatchBatches++;
      inputRevision++;
      const sent = forward(event.document, "change", () => next(event));
      related.follow(event.document, sent);
      return sent;
    },
    didClose: (document, next) => {
      outsideWatchBatches++;
      inputRevision++;
      presentationLifetimes.set(document, (presentationLifetimes.get(document) ?? 0) + 1);
      return forward(document, "close", () => next(document));
    },
    workspace: {
      didChangeWatchedFile: async (event, next) => {
        const uri = vscode.Uri.parse(event.uri);
        // Global topology events are delivered separately, but still invalidate this client's pending report.
        inputRevision++;
        const topology = readWorkspaceActivationTopology(vscode);
        const raw = client.client;
        const watched = raw && (client.currentIncarnation(raw) == null
          || client.currentIncarnation(raw, event.uri) != null) ? client.watches : undefined;
        if (globalActivationTopologyOwner(topology, uri) != null) {
          outsideWatchBatches++;
          if (watched && !watched.matchesActivation(event)) currentDelivery().invalidate();
          return;
        }
        if (watched) return watched.observe(event, () => next(event));
        outsideWatchBatches++;
        await next(event);
      },
    },
    resolveCodeAction: async (action, token, next) => {
      if (!isAureliaTemplateCodeAction(action)) {
        // These commands already have their complete seed. A redundant server
        // resolve lets VS Code retire the action list (and its command arguments)
        // while Enter is being handled. The command still checks the current
        // document and asks the server for the explanation at invocation time.
        const command = action.command?.command;
        if (action.edit == null && (
          command === AureliaCommand.ExplainAttributeInterpretation
          || command === AureliaCommand.ExplainBindingUncertainty
          || command === AureliaCommand.ExplainFrameworkCapability
        )) return action;
        return next(action, token);
      }
      // Never return an earlier edit or command on withdrawal. The SDK can
      // resolve a held action again after its first resolution.
      const inert = action.edit || action.command ? { ...action, edit: undefined, command: undefined } : action;
      const refuse = (reason: string, recovery?: string) => {
        if (!token.isCancellationRequested) refuseCodeAction(vscode, logger, action.title, reason, recovery);
        return inert;
      };
      if (token.isCancellationRequested) return inert;
      const raw = client.client;
      const uri = templateCodeActionSourceUri(action);
      const sessionChanged = "the Aurelia workspace session changed";
      if (!raw || !uri) return refuse(sessionChanged);
      const incarnation = client.currentIncarnation(raw, uri);
      if (incarnation == null) return refuse(sessionChanged);
      const belongs = (key: string) => client.currentIncarnation(raw, key) === incarnation;
      const origin = vscode.workspace.textDocuments.find(open => !open.isClosed && sameDocumentUri(vscode, open.uri, uri));
      const version = origin?.version;
      const revision = inputRevision;
      const check = () => {
        if (token.isCancellationRequested) return false;
        if (!belongs(uri)) throw new Error(sessionChanged);
        if (!origin || origin.isClosed || origin.version !== version || !vscode.workspace.textDocuments.includes(origin)
          || inputRevision !== revision) throw new Error("the source or project inputs changed");
        const hidden = unsynchronizedInput(vscode, file => belongs(file.toString()));
        if (hidden) throw new Error(hidden);
        return true;
      };
      try {
        if (!check()) return inert;
        const request = raw.code2ProtocolConverter.asCodeActionSync(inert);
        const resolve = () => raw.sendRequest<LanguageClientProtocol.CodeAction>("codeAction/resolve", request, token);
        const resolved = await resolve();
        if (!check()) return inert;
        const refusal = templateCodeActionResolveRefusalFromData(resolved.data);
        if (refusal) return refuse(refusal.reason, templateCodeActionRefusalRecovery(refusal.kind));
        if (!resolved.edit || resolved.command) return refuse("the action is no longer applicable");
        const converted = await raw.protocol2CodeConverter.asCodeAction(resolved, token);
        if (!check()) return inert;
        if (!converted?.edit || converted.command) return refuse("the action is no longer applicable");

        // A closed base class or a registration can change without a file
        // notification. Ask for the same action again after conversion, not
        // just its still-identical target buffer. Never substitute a new edit.
        const fresh = await resolve();
        if (!check()) return inert;
        if (fresh.command || !isDeepStrictEqual(fresh.data, resolved.data)
          || !isDeepStrictEqual(fresh.edit, resolved.edit)) return refuse("the repair changed during review");
        await assertWorkspaceEditTransactionCurrent(vscode, resolved.edit, "editor documents changed", converted.edit);
        if (!check()) return inert;
        for (const change of resolved.edit.documentChanges ?? []) {
          if (!("textDocument" in change) || !belongs(change.textDocument.uri)) return refuse(sessionChanged);
        }
        return converted;
      } catch (error) {
        return refuse(error instanceof Error ? error.message : "the current edit could not be verified");
      }
    },
  };
}

// A mode change may close and reopen even the same document object.
const presentationLifetimes = new WeakMap<TextDocument, number>();

/** A URI and a version can both repeat after a close and reopen. */
function captureEditorTarget(vscode: VscodeApi, client: MiddlewareLanguageClient, params: unknown, origin?: TextDocument) {
  const raw = client.client;
  const key = (params as { textDocument?: { uri?: string } } | undefined)?.textDocument?.uri;
  const incarnation = raw ? client.currentIncarnation(raw, key) : null;
  const document = origin ?? (key == null ? null : vscode.workspace.textDocuments.find(open => open.uri.toString() === key));
  const version = document?.version;
  const language = document?.languageId;
  const lifetime = document && presentationLifetimes.get(document);
  const samePresentation = () => raw != null && client.client === raw
    && (key == null || (document != null && !document.isClosed
      && presentationLifetimes.get(document) === lifetime
      && document.languageId === language && document.uri.toString() === key
      && vscode.workspace.textDocuments.includes(document)));
  const sameBuffer = () => samePresentation() && document?.version === version;
  return {
    raw, key, incarnation, language, samePresentation, sameBuffer, document,
    retired: () => !raw || incarnation == null || client.client !== raw || client.currentIncarnation(raw, key) !== incarnation,
    current: () => raw != null && incarnation != null && sameBuffer()
      && client.currentIncarnation(raw, key) === incarnation,
  };
}

/** A scheduling signal only. Never infer a title or a plan from a diagnostic. */
function repairAtCaret(vscode: VscodeApi, document: TextDocument, value: unknown): boolean {
  const editor = vscode.window?.activeTextEditor;
  const point = editor?.document === document && editor.selection?.active;
  const report = value as DocumentDiagnosticReport | undefined;
  if (!point || report?.kind !== "full" || !Array.isArray(report.items)) return false;
  return report.items.some(item => {
    const data = item?.data as { semanticRuntime?: { repairAffordance?: { readiness?: string } } } | undefined;
    if (data?.semanticRuntime?.repairAffordance?.readiness !== "ready-to-plan") return false;
    if (!item.range?.start || !item.range.end) return false;
    const { start, end } = item.range;
    return (start.line < point.line || start.line === point.line && start.character <= point.character)
      && (end.line > point.line || end.line === point.line && end.character >= point.character);
  });
}

/**
 * An SDK retry for a tab just left can arrive before the Workbench has
 * offered the new editor's hover. Only yield to a real template pull
 * already in flight in that editor when the cancelled wire settled.
 * Bind the opportunity to that one pull, not to a timer or the URI.
 */
function prioritizeDiagnostics(vscode: VscodeApi, client: MiddlewareLanguageClient, reads: EditorReadWindow) {
  const issued = new WeakMap<TextDocument, {
    token: CancellationToken;
    reply: Promise<unknown>;
    current: () => boolean;
    retries?: WeakMap<TextDocument, { current: () => boolean; interest: CancellationToken }>;
  }>();
  const dispatch = <T>(params: unknown, token: CancellationToken | undefined, send: () => Promise<T>) => {
    if (!token) return reads.run(send);
    const target = captureEditorTarget(vscode, client, params);
    const { raw, key, incarnation, language, document } = target;
    if (!document || !raw || !key || !language || !TEMPLATE_LANGUAGE_IDS.has(language) || !target.current()) {
      return reads.run(send);
    }

    const issue = () => {
      const reply = Promise.resolve(send());
      const pull = { token, current: target.current, reply };
      issued.set(document, pull);
      const release = (error?: unknown) => {
        if (issued.get(document) !== pull) return;
        issued.delete(document);
        if (!token.isCancellationRequested && !(error instanceof ResponseError && error.code === LSPErrorCodes.RequestCancelled)) return;
        const editor = vscode.window?.activeTextEditor?.document;
        const prior = editor && issued.get(editor);
        if (!editor || !prior || prior.token.isCancellationRequested || !prior.current() || !target.current()) return;
        const interest = client.editorInterest?.(editor);
        if (interest) (prior.retries ??= new WeakMap()).set(document, { current: target.current, interest });
      };
      // Observe the actual wire, not conversion, and preserve the original
      // rejection for the SDK's own cancellation and rescheduling decisions.
      void reply.then(report => {
        if (issued.get(document) === pull && !token.isCancellationRequested && target.current()
          && repairAtCaret(vscode, document, report)) reads.offerRepair(document);
        release();
      }, release);
      return reply;
    };

    const active = vscode.window?.activeTextEditor?.document;
    const shown = vscode.window?.visibleTextEditors;
    const pull = active && issued.get(active);
    const retry = pull?.retries?.get(document);
    pull?.retries?.delete(document);
    if (active && !active.isClosed && shown?.some(editor => editor.document === active)
      && !shown.some(editor => editor.document.uri.toString() === key)
      && client.currentIncarnation(raw, active.uri.toString()) === incarnation) {
      const prior = pull && retry?.current() ? {
        token: pull.token, interest: retry.interest, current: () => issued.get(active) === pull && pull.current(),
      } : undefined;
      return reads.inactive(token, target.current, issue, key, vscode.window.onDidChangeVisibleTextEditors, prior);
    }
    return reads.run(issue);
  };

  // A refresh sent behind this pull can occupy the Worker for the entire
  // interval in which the user invokes a repair. Keep it on this side of
  // the wire until the pull has had a chance to offer the next turn. Do
  // not follow replacement pulls, another tab, or a cancelled acquisition.
  const beforeRefresh = (document: TextDocument): Promise<void> | undefined => {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document !== document || !editor.selection?.active) return;
    const pull = issued.get(document);
    if (!pull || !pull.current() || pull.token.isCancellationRequested) return reads.afterRepair(document);
    return untilContextCancellation(pull.reply, pull.token).then(
      () => pull.current() && !pull.token.isCancellationRequested ? reads.afterRepair(document) : undefined,
      () => undefined,
    );
  };
  return { dispatch, beforeRefresh };
}

function prioritizeEditorReads(
  vscode: VscodeApi,
  client: MiddlewareLanguageClient,
  reads: EditorReadWindow,
  related: RelatedSourceHandoff,
  send: NonNullable<Middleware["sendRequest"]>,
): NonNullable<Middleware["sendRequest"]> {
  const admission = client.initialConfirmation;
  const diagnostic = prioritizeDiagnostics(vscode, client, reads);
  let opening: Promise<boolean> | undefined;
  if (admission) {
    // Let initial diagnostic pulls enter first. A separate cold graph for
    // ownership or decorations could otherwise get ahead of the first pull.
    opening = reads.run(async () => {
      try {
        const accepted = await admission;
        if (accepted) await new Promise<void>(resolve => setImmediate(resolve));
        return accepted;
      } finally {
        opening = undefined;
      }
    });
  }
  return (type, params, token, next) => {
    const method = typeof type === "string" ? type : type.method;
    const dispatch = () => send(type, params, token, next);
    if (method === "textDocument/hover") {
      return reads.run(() => related.hover(params, token, p => send(type, p, token, next)), "foreground");
    }
    if (method === "textDocument/completion"
      || method === "textDocument/definition" || method === "textDocument/references"
      || method === AureliaProtocolRequest.RelatedFiles) {
      return reads.run(dispatch, "foreground");
    }
    if (method === "textDocument/diagnostic") return diagnostic.dispatch(params, token, dispatch);
    if (method === "textDocument/codeAction") {
      const action = params as CodeActionParams | undefined;
      if (action?.context?.triggerKind === CodeActionTriggerKind.Invoked) {
        return reads.invokeRepair(action.textDocument?.uri, dispatch);
      }
    }
    if (!isBackgroundRead(method, params)) return dispatch();

    // Only the active editor's explicit ownership transition carries a
    // startup deadline. Don't make it wait for decorations or SDK conversion.
    const active = method === AureliaProtocolRequest.SourceOwnership && activeOwnershipRead(params, token);
    const park = method === AureliaProtocolRequest.RelatedFileSources
      ? related.park(params, token, doc => {
          const owner = captureEditorTarget(vscode, client, { textDocument: { uri: doc.uri.toString() } }, doc);
          return () => owner.samePresentation() && !owner.retired();
        })
      : undefined;
    const issue = () => active ? related.send(active, params, p => send(type, p, token, next)) : dispatch();
    // The SDK already chose a connection and synchronized its open documents.
    // Never apply a queued position to a different buffer or Worker.
    const target = active
      ? captureEditorTarget(vscode, client, { textDocument: { uri: active.document.uri.toString() } }, active.document)
      : captureEditorTarget(vscode, client, params);
    const pending = (active ? opening : undefined) ?? client.initialConfirmation;
    if (pending) {
      // Superseded cursor work must not wait for a slow workspace to start.
      // The confirmation itself only resolves, and belongs to the whole client.
      const stop = beginReadWait("confirmation");
      const approval = token ? untilContextCancellation(pending, token).catch(() => false) : pending;
      const after = () => approval.then(accepted => {
        stop?.();
        if (token?.isCancellationRequested || !accepted) {
          throw new ResponseError(LSPErrorCodes.RequestCancelled, "Workspace confirmation interrupted.");
        }
        if (!target.sameBuffer()) {
          throw new ResponseError(LSPErrorCodes.ContentModified, "Editor changed during workspace confirmation.");
        }
        if (active) return issue();
        const admitted = captureEditorTarget(vscode, client, params);
        return reads.background(token, admitted.current, dispatch, park);
      });
      return active ? reads.run(after) : after();
    }
    if (active && !active.startup && !active.replaces && target.current()) {
      const prior = diagnostic.beforeRefresh(active.document);
      if (prior) return reads.run(async () => {
        // The deadline only releases a stalled queue. No ownership decision
        // is implied: the ordinary request still runs and checks its answer.
        await settlesBeforeDeadline(untilContextCancellation(prior, active.token), INITIAL_CONTEXT_READINESS_TIMEOUT_MS);
        if (active.token.isCancellationRequested) throw new ResponseError(LSPErrorCodes.RequestCancelled, "Context superseded.");
        if (!target.current() || vscode.window.activeTextEditor?.document !== active.document) {
          throw new ResponseError(LSPErrorCodes.ContentModified, "Editor changed before ownership refresh.");
        }
        return issue();
      });
    }
    return active || target.incarnation == null ? reads.run(issue) : reads.background(token, target.current, dispatch, park);
  };
}

/** Inspect the typed projection before conversion drops its wire metadata.
 * A hidden draft can change routing or a form's data types without changing
 * the cursor. Never infer the kind of hover from its Markdown. */
function contextualRequests(
  vscode: VscodeApi, client: MiddlewareLanguageClient, delivery: () => EditorReadDelivery,
  observe?: Middleware["sendRequest"],
): NonNullable<Middleware["sendRequest"]> {
  const marked = (value: unknown): value is ActiveNavigationProjection | ActiveFormProjection =>
    typeof value === "object" && value != null && (
      ("aureliaNavigation" in value && value.aureliaNavigation === true)
      || ("aureliaFormWrite" in value && value.aureliaFormWrite === true));
  return (type, params, token, next) => {
    const method = typeof type === "string" ? type : type.method;
    if (method === "textDocument/semanticTokens/full" || method === "textDocument/foldingRange"
      || method === "textDocument/documentHighlight") {
      // These passive projections have no replay. After a synchronized
      // change, delivery would have to withdraw even a successful answer.
      // Let the SDK cancel tokens or decline folding/highlights as usual.
      const uri = (params as { textDocument?: { uri?: string } } | undefined)?.textDocument?.uri;
      if (delivery().crossedInput(method, uri, token)) {
        markReadWithdrawal("input-changed");
        return Promise.reject(new ResponseError(LSPErrorCodes.ContentModified, "Inputs changed before dispatch."));
      }
    }
    if (method === "textDocument/hover" || method === "textDocument/diagnostic"
      || method === AureliaProtocolRequest.ResourceInventory || method === AureliaProtocolRequest.AnalysisLimitations) {
      const post = next;
      next = (request, values, cancellation) => {
        const active = delivery();
        const reply = method === "textDocument/diagnostic"
          ? active.diagnostic(cancellation, wire => post(request, values, wire),
            (values as { textDocument?: { uri?: string } } | undefined)?.textDocument?.uri)
          : post(request, values, cancellation);
        active.startup.issued(method, values, cancellation, reply);
        return reply;
      };
    }
    if (method === AureliaProtocolRequest.RelatedFileSources && token) {
      const uris = (params as RelatedFileSourcesParams | undefined)?.sourceUris;
      const doc = vscode.window?.activeTextEditor?.document;
      const end = discoveryDeadline();
      if (end != null && doc && TEMPLATE_LANGUAGE_IDS.has(doc.languageId) && Array.isArray(uris)
        && uris.length === 1 && uris[0] === doc.uri.toString()) {
        const key = doc.uri.toString();
        const target = captureEditorTarget(vscode, client, { textDocument: { uri: key } }, doc);
        const current = () => performance.now() < end && target.current() && vscode.window.activeTextEditor?.document === doc;
        return delivery().startup.run(vscode, key, token, current, wire =>
          observe ? observe(type, params, wire, next) : next(type, params, wire));
      }
    }
    if (method === AureliaProtocolRequest.SourceOwnership) {
      const active = activeOwnershipRead(params, token);
      if (active) {
        const key = active.document.uri.toString();
        const target = captureEditorTarget(vscode, client, { textDocument: { uri: key } }, active.document);
        const current = () => target.current() && vscode.window.activeTextEditor?.document === active.document;
        const reads = delivery();
        const dispatch = () => reads.startup.run(vscode, key, active.token, current, wire =>
          observe ? observe(type, params, wire, next) : next(type, params, wire), active);
        // The facade owns the retry budget. Never turn a withdrawn owner into
        // an authoritative "not owned", or retry an unrelated background read.
        const stale = () => new ResponseError(
          active.token.isCancellationRequested ? LSPErrorCodes.RequestCancelled : LSPErrorCodes.ContentModified,
          "Active document ownership was superseded.",
        );
        if (!current() || active.token.isCancellationRequested) {
          markReadWithdrawal(target.retired() ? "session" : "presentation");
          return Promise.reject(stale());
        }
        return reads.read(method, {
          ...target, key, current, onAccepted: check => active.accept(check),
        }, token, dispatch).then(value => {
          if (value == null) throw stale();
          return value;
        });
      }
    }
    if (method !== "textDocument/hover" && method !== "textDocument/definition") {
      return observe ? observe(type, params, token, next) : next(type, params, token);
    }
    const target = captureEditorTarget(vscode, client, params);
    const { raw, incarnation, key } = target;
    if (!key) return next(type, params, token);
    const contextual = (value: unknown) => Array.isArray(value) ? value.some(marked) : marked(value);
    const send = (attempt: { policy?: { current(): boolean; dispose(): void } }) => {
      if (method === "textDocument/hover" && raw && !token?.isCancellationRequested && params && typeof params === "object"
        && target.language && TEMPLATE_LANGUAGE_IDS.has(target.language) && !attempt.policy) {
        const policy = hoverPolicy(vscode, raw, key);
        if (policy) {
          attempt.policy = policy;
          return next(type, { ...params, aureliaHoverPolicy: policy.answer }, token);
        }
      }
      return next(type, params, token);
    };
    // Both protocol methods admit a null result, though the generic SDK
    // middleware signature can't narrow its result type by method.
    const guarded = delivery().request(method, { ...target, key }, token, send, contextual) as ReturnType<typeof send>;
    return guarded.then(result => {
      if (!raw || !contextual(result)) return result;
      const hidden = unsynchronizedInput(vscode, uri => client.currentIncarnation(raw, uri.toString()) === incarnation);
      if (!hidden) return result;
      if (method === "textDocument/definition") return null as typeof result;
      // Preserve the host's ordinary binding card and diagnostic in the
      // same range, but never a reader inferred from unseen inputs.
      if (marked(result) && typeof result.aureliaBindingMarkdown === "string") {
        return { ...result, contents: { kind: "markdown", value: result.aureliaBindingMarkdown } };
      }
      const subject = marked(result) && "aureliaFormWrite" in result ? "Form binding" : "Routing context";
      return { ...result, contents: { kind: "plaintext", value: `${subject} unavailable. ${hidden}` } };
    });
  };
}

/** Mirror the SDK's workspace/configuration lookup on the exact protocol
 * resource, not the active editor, workspace folder or language override.
 * No setting is retained across sends, including a retry of the same hover. */
function hoverPolicy(vscode: VscodeApi, client: MiddlewareRawClient, scopeUri: string) {
  const offered = client.initializeResult?.capabilities.experimental;
  if (!offered || typeof offered !== "object" || !("aureliaHoverPolicy" in offered)) return;
  const policy = offered.aureliaHoverPolicy;
  if (!policy || typeof policy !== "object" || !("schema" in policy) || policy.schema !== AURELIA_HOVER_POLICY_SCHEMA
    || !("routerComparisons" in policy) || !Array.isArray(policy.routerComparisons)) return;
  try {
    const resource = client.protocol2CodeConverter.asUri?.(scopeUri);
    if (!resource || resource.toString() !== scopeUri) return;
    const read = () => vscode.workspace.getConfiguration("aurelia", resource).get("routerComparison");
    const value = read();
    if (typeof value !== "string" || (value !== "off" && !policy.routerComparisons.includes(value))) return;
    const answer: HoverPolicy = {
      schema: AURELIA_HOVER_POLICY_SCHEMA, scopeUri, routerComparison: value as HoverPolicy["routerComparison"],
    };
    let changed = false;
    const subscription = vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration("aurelia.routerComparison", resource)) changed = true;
    });
    return {
      answer,
      current() {
        try { return !changed && read() === value; } catch { return false; }
      },
      dispose() { subscription.dispose(); },
    };
  } catch {
    // Unknown or unavailable settings keep the original server pull.
    return;
  }
}

function providerMiddleware(
  vscode: VscodeApi,
  client: MiddlewareLanguageClient,
  inputRevision: () => number,
  outsideWatchBatches: () => number,
  nativeOwnership?: NativeTypeScriptProblemOwnership,
  support?: Pick<SupportReportService, "acceptDiagnosticResult">,
): Pick<Middleware, "provideDiagnostics" | "provideCompletionItem"> {
  // Only this provider can attest that its own input guard withdrew an
  // otherwise successful conversion. A thrown SDK/client error cannot opt in
  // by carrying a similarly named property.
  const withdrawals = extensionHostTailObservationEnabled() ? new WeakMap<Error, number>() : null;
  const provideDiagnostics: NonNullable<Middleware["provideDiagnostics"]> = async (document, previousResultId, token, next) => {
    const requested = "uri" in document ? document : undefined;
    const uri = "uri" in document ? document.uri : document;
    const key = uri.toString();
    // On retry the SDK can pass the previous (closed) document object for the same URI.
    // Bind to the actual live instance before capturing its version; never inherit a retired result id.
    const find = () => vscode.workspace.textDocuments.find(open => !open.isClosed && open.uri.toString() === key);
    const visible = find();
    // SDK cancellation can retry by URI without re-running the document selector.
    // A switch to Plain Text relinquishes diagnostics, even if the model stayed visible.
    if (visible && !hasSynchronizedLanguage(visible)) return undefined;
    const active = visible ?? (requested?.isClosed ? undefined : requested);
    const version = active?.version;
    const previous = active !== requested ? undefined
      : nativeOwnership == null ? previousResultId : nativeOwnership.previousResultId(uri, previousResultId);
    const raw = client.client;
    const incarnation = raw && client.currentIncarnation(raw, key);
    const revision = inputRevision();
    const otherInputs = outsideWatchBatches();
    const watches = client.watches;
    const since = watches?.begin();
    let unchangedBatch = false;
    let report;
    try {
      report = await next(active ?? uri, previous, token);
      // A raw invalidation reschedules the entire SDK pull. During a stream
      // of identical writes that can keep an already repaired Problem visible
      // forever. Release only this exact, identified report, and only after
      // every crossing batch has proved it made no semantic change.
      if (watches && since != null && !token.isCancellationRequested && revision !== inputRevision()
        && otherInputs === outsideWatchBatches() && report?.resultId
        && ("items" in report || report.resultId === previous)
        && !watches.changed(since) && !watches.uncertain(since)) {
        const settled = !watches.waiting(since) || await watches.settle(since, token);
        unchangedBatch = settled && !watches.waiting(since) && !watches.changed(since) && !watches.uncertain(since);
      }
    } catch (error) {
      // didClose already marked this pull outdated. Re-throwing SDK cancellation here
      // would override that state, retry the same URI in Plain Text and mark the version
      // as pulled, suppressing the next genuine HTML didOpen at the same version.
      const current = find();
      if (current && !hasSynchronizedLanguage(current) && error instanceof vscode.CancellationError) return undefined;
      throw error;
    } finally {
      watches?.end();
    }
    const now = find();
    if (now && !hasSynchronizedLanguage(now)) return undefined;
    // Pull-on-change is deliberately disabled. Before the settled refresh arrives the SDK's
    // token may still be live while the converted report already describes obsolete text.
    // Cancellation reschedules a pull; an empty/unchanged substitute would silently lose work.
    const latestRevision = inputRevision();
    if (token.isCancellationRequested || active?.isClosed || active?.version !== version || now !== visible
      || (revision !== latestRevision && (!unchangedBatch || otherInputs !== outsideWatchBatches()))
      || raw !== client.client
      || (raw && incarnation != null && client.currentIncarnation(raw, key) !== incarnation)) {
      const error = new vscode.CancellationError();
      markReadWithdrawal(raw !== client.client
        || (raw && incarnation != null && client.currentIncarnation(raw, key) !== incarnation) ? "session"
        : now !== visible || active?.isClosed || active?.version !== version ? "presentation"
        : watches && since != null && watches.uncertain(since) ? "watch-uncertain"
        : watches && since != null && watches.changed(since) ? "watch-changed" : "input-changed");
      if (!token.isCancellationRequested && revision < latestRevision) withdrawals?.set(error, latestRevision);
      throw error;
    }
    const projected = nativeOwnership == null ? report : nativeOwnership.project(uri, report);
    if (projected && raw) support?.acceptDiagnosticResult(token, key, version, client.currentIncarnation(raw, key));
    return projected;
  };
  if (!withdrawals) return { provideDiagnostics };
  return {
    provideDiagnostics: async (document, previousResultId, token, next) => {
      const observationId = nextExtensionHostObservationId("host-tail-diagnostics");
      if (observationId == null) return provideDiagnostics(document, previousResultId, token, next);
      const documentIdentity = observedDocumentIdentity(document);
      const revision = inputRevision();
      emitExtensionHostObservation({
        source: "language-client-provider",
        observationId,
        phase: "request",
        operation: "diagnostics",
        epochMilliseconds: Date.now(),
        monotonicMilliseconds: performance.now(),
        ...documentIdentity,
        inputRevision: revision,
        previousResultIdPresent: previousResultId !== undefined,
      });
      const attempt = { uri: documentIdentity.uri, token, interruptedAt: undefined as number | undefined };
      try {
        const report = await observedDiagnostic.run(attempt, () => provideDiagnostics(document, previousResultId, token, next));
        emitExtensionHostObservation({
          source: "language-client-provider",
          observationId,
          phase: "response",
          operation: "diagnostics",
          epochMilliseconds: Date.now(),
          monotonicMilliseconds: performance.now(),
          ...documentIdentity,
          reportKind: report?.kind ?? "null",
          itemCount: report != null && "items" in report ? report.items.length : null,
          resultIdPresent: report?.resultId != null,
          cancellationRequested: token.isCancellationRequested,
        });
        return report;
      } catch (error) {
        const serverRetriggerRequested = diagnosticServerRetriggerRequested(error);
        const withdrawnAtInputRevision = error instanceof vscode.CancellationError
          && !token.isCancellationRequested && !serverRetriggerRequested
          ? withdrawals.get(error) ?? attempt.interruptedAt : undefined;
        emitExtensionHostObservation({
          source: "language-client-provider",
          observationId,
          phase: "failed",
          operation: "diagnostics",
          epochMilliseconds: Date.now(),
          monotonicMilliseconds: performance.now(),
          ...documentIdentity,
          cancellationRequested: token.isCancellationRequested,
          errorName: error instanceof Error ? error.name : "Error",
          serverRetriggerRequested,
          withdrawnAtInputRevision: withdrawnAtInputRevision != null && withdrawnAtInputRevision > revision
            ? withdrawnAtInputRevision : undefined,
        });
        throw error;
      }
    },
    provideCompletionItem: async (document, position, context, token, next) => {
      const observationId = nextExtensionHostObservationId("host-tail-completion");
      if (observationId == null) return next(document, position, context, token);
      const documentIdentity = observedDocumentIdentity(document);
      emitExtensionHostObservation({
        source: "language-client-provider",
        observationId,
        phase: "request",
        operation: "completion",
        epochMilliseconds: Date.now(),
        monotonicMilliseconds: performance.now(),
        ...documentIdentity,
        line: position.line,
        character: position.character,
      });
      try {
        const result = await next(document, position, context, token);
        emitExtensionHostObservation({
          source: "language-client-provider",
          observationId,
          phase: "response",
          operation: "completion",
          epochMilliseconds: Date.now(),
          monotonicMilliseconds: performance.now(),
          ...documentIdentity,
          itemCount: Array.isArray(result) ? result.length : result?.items.length ?? 0,
          isIncomplete: Array.isArray(result) || result == null ? false : result.isIncomplete,
          cancellationRequested: token.isCancellationRequested,
        });
        return result;
      } catch (error) {
        emitExtensionHostObservation({
          source: "language-client-provider",
          observationId,
          phase: "failed",
          operation: "completion",
          epochMilliseconds: Date.now(),
          monotonicMilliseconds: performance.now(),
          ...documentIdentity,
          cancellationRequested: token.isCancellationRequested,
          errorName: error instanceof Error ? error.name : "Error",
        });
        throw error;
      }
    },
  };
}

function observedDocumentIdentity(document: TextDocument | Uri): {
  readonly uri: string;
  readonly documentVersion: number | null;
} {
  return "uri" in document
    ? { uri: document.uri.toString(), documentVersion: document.version }
    : { uri: document.toString(), documentVersion: null };
}

function diagnosticServerRetriggerRequested(error: unknown): boolean {
  try {
    if (error == null || typeof error !== "object" || !("data" in error)) return false;
    const data = error.data;
    return data != null
      && typeof data === "object"
      && "retriggerRequest" in data
      && data.retriggerRequest === true;
  } catch {
    return false;
  }
}

function isAureliaTemplateCodeAction(action: CodeAction): boolean {
  const data = (action as CodeAction & { readonly data?: unknown }).data;
  if (data == null || typeof data !== "object" || Array.isArray(data)) {
    return false;
  }
  const semanticRuntime = (data as Record<string, unknown>)["semanticRuntime"];
  if (semanticRuntime == null || typeof semanticRuntime !== "object" || Array.isArray(semanticRuntime)) {
    return false;
  }
  const resolve = (semanticRuntime as Record<string, unknown>)["resolve"];
  return resolve != null
    && typeof resolve === "object"
    && !Array.isArray(resolve)
    && (resolve as Record<string, unknown>)["schema"] === AURELIA_TEMPLATE_CODE_ACTION_RESOLVE_SCHEMA;
}

function templateCodeActionSourceUri(action: CodeAction): string | null {
  const data = (action as CodeAction & { readonly data?: unknown }).data;
  if (data == null || typeof data !== "object" || Array.isArray(data)) return null;
  const semanticRuntime = (data as Record<string, unknown>)["semanticRuntime"];
  if (semanticRuntime == null || typeof semanticRuntime !== "object" || Array.isArray(semanticRuntime)) return null;
  const resolve = (semanticRuntime as Record<string, unknown>)["resolve"];
  if (resolve == null || typeof resolve !== "object" || Array.isArray(resolve)) return null;
  const textDocument = (resolve as Record<string, unknown>)["textDocument"];
  if (textDocument == null || typeof textDocument !== "object" || Array.isArray(textDocument)) return null;
  const uri = (textDocument as Record<string, unknown>)["uri"];
  return typeof uri === "string" ? uri : null;
}

function refuseCodeAction(
  vscode: VscodeApi,
  logger: ClientLogger,
  title: string,
  reason: string,
  recovery = "Request the code action again.",
): void {
  logger.warn(`[codeAction] '${title}' was not applied because ${reason}`);
  void vscode.window.showWarningMessage(
    `Aurelia code action was not applied because ${reason}${reason.endsWith(".") ? "" : "."} ${recovery}`,
  );
}

function templateCodeActionRefusalRecovery(kind: TemplateCodeActionResolveRefusalKind): string {
  switch (kind) {
    case "sourceDocumentUnavailable":
      return "Restore or reopen the source document before requesting another code action.";
    case "semanticPlanNoLongerMatches":
      return "Review the current source, then request a fresh code action.";
    case "semanticPlanAmbiguous":
      return "Disambiguate the current source before requesting another code action.";
    case "editMappingFailed":
      return "Review the current source and make the change manually.";
  }
}

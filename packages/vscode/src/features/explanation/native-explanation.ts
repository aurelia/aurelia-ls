import type { RuntimeAnswerTransport } from "@aurelia-ls/language-server/protocol";
import type { MessageItem, TextDocument } from "vscode";
import { sameDocumentUri } from "../../core/uri-identity.js";
import {
  emitExtensionHostObservation,
  nextExtensionHostObservationId,
} from "../../extension-host-observation.js";
import type { VscodeApi } from "../../vscode-api.js";

export interface ProtocolPositionLike {
  readonly line: number;
  readonly character: number;
}

export interface ProtocolRangeLike {
  readonly start: ProtocolPositionLike;
  readonly end: ProtocolPositionLike;
}

interface ExplanationSeedLike {
  readonly uri: string;
  readonly documentVersion: number;
}

export type NativeExplanationSourceTarget =
  | {
      readonly state: "available";
      readonly location: {
        readonly uri: string;
        readonly range: ProtocolRangeLike;
        readonly label: string;
      };
    }
  | { readonly state: "absent" }
  | { readonly state: "unavailable"; readonly reason: string };

export interface NativeExplanationNextStep {
  readonly kind: string;
  readonly label: string;
  readonly relatedQueryKind: string | null;
  readonly source: NativeExplanationSourceTarget;
}

export interface NativeExplanation {
  readonly conclusion: {
    readonly title: string;
    readonly explanation: string;
    readonly action: string;
  };
  readonly uncertainty: {
    readonly state: string;
    readonly explanation: string;
  };
  readonly nextSteps: readonly NativeExplanationNextStep[];
}

export interface ExplanationButton extends MessageItem {
  readonly stepKey: string;
}

interface ActionSeed extends ExplanationSeedLike {
  readonly projectKey: string;
  readonly position: ProtocolPositionLike;
  readonly range: ProtocolRangeLike;
}

/** Just the shared action shape. Each command checks its own cursor and subject. */
export function isExplanationActionSeed(value: unknown): value is ActionSeed {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const seed = value as Record<string, unknown>;
  return typeof seed["uri"] === "string" && seed["uri"].length > 0
    && typeof seed["projectKey"] === "string" && seed["projectKey"].length > 0
    && isNonNegativeInteger(seed["documentVersion"])
    && isProtocolPositionLike(seed["position"])
    && isProtocolRangeLike(seed["range"]);
}

export async function explanationActionOrigin<Seed extends ActionSeed>(
  vscode: VscodeApi,
  seed: Seed | null,
  invalidMessage: string,
) {
  if (seed != null) {
    const document = await explanationDocument(vscode, seed.uri);
    if (document) return { document, seed };
  }
  await vscode.window.showInformationMessage(invalidMessage);
  return null;
}

async function explanationDocument(
  vscode: VscodeApi,
  uri: string,
): Promise<TextDocument | null> {
  const open = vscode.workspace.textDocuments.find((document) => sameDocumentUri(vscode, document.uri, uri));
  if (open != null) return open;
  try {
    return await vscode.workspace.openTextDocument(vscode.Uri.parse(uri, true));
  } catch {
    return null;
  }
}

export function explanationDocumentIsCurrent(
  vscode: VscodeApi,
  document: TextDocument,
  seed: ExplanationSeedLike,
  invocationVersion: number,
): boolean {
  return document.isClosed !== true
    && document.version === invocationVersion
    && document.version === seed.documentVersion
    && sameDocumentUri(vscode, document.uri, seed.uri);
}

export async function presentNativeExplanation<TStep extends NativeExplanationNextStep>(
  vscode: VscodeApi,
  explanation: NativeExplanation & { readonly nextSteps: readonly TStep[] },
  buttonTitle: (step: TStep) => string = (step) => step.label,
): Promise<ExplanationButton | null> {
  const detail = [
    explanation.conclusion.explanation,
    ...(explanation.uncertainty.state === "closed" ? [] : [explanation.uncertainty.explanation]),
    explanation.conclusion.action,
  ].map((value) => value.trim()).filter((value) => value.length > 0).join("\n\n");
  const groups = new Map<string, TStep[]>();
  for (const step of sourceBackedExplanationSteps(explanation)) {
    const key = explanationStepKey(step);
    const entries = groups.get(key) ?? [];
    entries.push(step);
    groups.set(key, entries);
  }
  const buttons = [...groups]
    .filter(([, steps]) => steps.length === 1)
    .slice(0, 3)
    .map(([stepKey, [step]]) => ({ title: buttonTitle(step!), stepKey }));
  const observationId = nextExtensionHostObservationId("native-explanation");
  const presentation = vscode.window.showInformationMessage<ExplanationButton>(
    explanation.conclusion.title,
    { modal: true, detail },
    ...buttons,
  );
  if (observationId != null) {
    emitExtensionHostObservation({
      source: "native-explanation",
      observationId,
      phase: "modal-requested",
      title: explanation.conclusion.title,
      uncertaintyState: explanation.uncertainty.state,
      buttonCount: buttons.length,
      modal: true,
    });
  }
  const selected = await presentation;
  if (observationId != null) {
    emitExtensionHostObservation({
      source: "native-explanation",
      observationId,
      phase: "modal-settled",
      selectedStepKey: selected?.stepKey ?? null,
    });
  }
  return selected ?? null;
}

function sourceBackedExplanationSteps<TStep extends NativeExplanationNextStep>(
  explanation: { readonly nextSteps: readonly TStep[] },
): TStep[] {
  return explanation.nextSteps.filter((step) =>
    step.source.state === "available" && step.label.trim().length > 0
  );
}

function explanationStepKey(step: NativeExplanationNextStep): string {
  return JSON.stringify([step.kind, step.label, step.relatedQueryKind]);
}

/** A partial answer can explain its uncertainty; an inapplicable one cannot. */
export function hasExplanationCoverage(coverage: RuntimeAnswerTransport["coverage"]): boolean {
  return coverage === "complete" || coverage === "open" || coverage === "truncated";
}

type ExplanationReply<T> = {
  readonly documentVersion: number | null;
  readonly answer: Pick<RuntimeAnswerTransport, "result" | "selection" | "coverage"> | null;
  readonly result: { readonly status: "explained"; readonly explanation: T } | { readonly status: "refused" };
};

export function exactExplanation<T>(seed: ExplanationSeedLike, response: ExplanationReply<T> | null): T | null {
  return response?.documentVersion === seed.documentVersion
    && response.answer?.result === "answered"
    && response.answer.selection === "exact"
    && hasExplanationCoverage(response.answer.coverage)
    && response.result.status === "explained"
    ? response.result.explanation
    : null;
}

/**
 * The button identifies a step, not a destination. Read again and follow
 * only the one current step for the same subject. Per-feature admission,
 * subject identity and interpretation of the evidence stay with the caller.
 */
export async function presentVerifiedExplanation<Reply, Explanation extends NativeExplanation>(
  vscode: VscodeApi,
  document: TextDocument,
  seed: ExplanationSeedLike,
  feature: {
    /** Resource selection may already have read the requested scope. */
    initial?: { readonly response: Reply; readonly invocationVersion: number };
    request: () => Promise<Reply>;
    select: (response: Reply) => Explanation | null;
    subjectKey: (explanation: Explanation) => string;
    refusal: (response: Reply) => string;
    staleMessage: string;
    unavailableMessage: string;
    present?: (explanation: Explanation) => Promise<ExplanationButton | null>;
  },
): Promise<boolean> {
  const invocationVersion = feature.initial?.invocationVersion ?? document.version;
  const current = () => explanationDocumentIsCurrent(vscode, document, seed, invocationVersion);
  const refuse = async (message = feature.staleMessage) => {
    await vscode.window.showInformationMessage(message);
    return false;
  };
  if (!feature.initial && !current()) return refuse();
  const first = feature.initial ? feature.initial.response : await feature.request();
  if (!current()) return refuse();
  const initial = feature.select(first);
  if (!initial) return refuse(feature.refusal(first));
  const key = feature.subjectKey(initial);
  const selected = feature.present
    ? await feature.present(initial)
    : await presentNativeExplanation(vscode, initial);
  if (!selected) return true;
  if (!current()) return refuse();

  const response = await feature.request();
  if (!current()) return refuse();
  const fresh = feature.select(response);
  if (!fresh || feature.subjectKey(fresh) !== key) return refuse();
  const matches = sourceBackedExplanationSteps(fresh)
    .filter(step => explanationStepKey(step) === selected.stepKey);
  if (matches.length !== 1) return refuse();
  const step = matches[0]!;
  if (step.source.state !== "available") return refuse();
  const { uri, range } = step.source.location;
  try {
    // An actionable requery returns to the verified origin, not a different
    // document later opened under the same URI.
    const target = step.kind === "requery" && sameDocumentUri(vscode, document.uri, uri)
      ? document
      : await vscode.workspace.openTextDocument(vscode.Uri.parse(uri, true));
    if (!current()) return refuse();
    await vscode.window.showTextDocument(target, {
      preview: true,
      selection: new vscode.Range(
        new vscode.Position(range.start.line, range.start.character),
        new vscode.Position(range.end.line, range.end.character),
      ),
    });
    return true;
  } catch {
    return refuse(feature.unavailableMessage);
  }
}

function isProtocolPositionLike(value: unknown): value is ProtocolPositionLike {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const position = value as Record<string, unknown>;
  return isNonNegativeInteger(position["line"]) && isNonNegativeInteger(position["character"]);
}

export function isProtocolRangeLike(value: unknown): value is ProtocolRangeLike {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const range = value as Record<string, unknown>;
  return isProtocolPositionLike(range["start"])
    && isProtocolPositionLike(range["end"])
    && compareProtocolPositions(range["start"], range["end"]) <= 0;
}

export function protocolPositionWithinRange(
  position: ProtocolPositionLike,
  range: ProtocolRangeLike,
): boolean {
  return compareProtocolPositions(range.start, position) <= 0
    && compareProtocolPositions(position, range.end) <= 0;
}

export function protocolRangesOverlap(left: ProtocolRangeLike, right: ProtocolRangeLike): boolean {
  return compareProtocolPositions(left.start, right.end) <= 0
    && compareProtocolPositions(right.start, left.end) <= 0;
}

export function protocolRangesEqual(left: ProtocolRangeLike, right: ProtocolRangeLike): boolean {
  return compareProtocolPositions(left.start, right.start) === 0
    && compareProtocolPositions(left.end, right.end) === 0;
}

export function compareProtocolPositions(
  left: ProtocolPositionLike,
  right: ProtocolPositionLike,
): number {
  return left.line === right.line ? left.character - right.character : left.line - right.line;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

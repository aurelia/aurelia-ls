import type { ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import {
  CancellationTokenSource,
  Diagnostic,
  DiagnosticServerCancellationData,
  LSPErrorCodes,
  ResponseError,
  type MessageConnection,
  type Range,
} from "vscode-languageserver/node";
import {
  decodeDocumentDiagnosticResponse,
  documentDiagnosticParams,
  requireInitialDiagnosticPullForCycle,
} from "../../../../lane-harness/scripts/run-lane.mjs";

type Row = Diagnostic & { message: string };
export type FullDiagnosticPull = { kind: "full"; resultId: string; items: Row[] };
type DiagnosticPull = FullDiagnosticPull | { kind: "unchanged"; resultId: string; retainedItems: Row[] };

function validRange({ start, end }: Range): boolean {
  return [start.line, start.character, end.line, end.character].every(Number.isInteger)
    && (start.line < end.line || (start.line === end.line && start.character <= end.character));
}

function isDiagnostic(value: unknown): value is Row {
  return value != null && Diagnostic.is(value) && Diagnostic.is3_17(value)
    && validRange(value.range)
    && (value.severity === undefined || [1, 2, 3, 4].includes(value.severity))
    && (value.tags === undefined || (Array.isArray(value.tags) && value.tags.every(tag => tag === 1 || tag === 2)))
    && (value.relatedInformation ?? []).every(row => validRange(row.location.range));
}

/** The lane decoder checks the wire envelope; it doesn't retain a client's previous rows. */
function decodePull(uri: string, result: unknown, prior: FullDiagnosticPull | undefined) {
  const decoded = decodeDocumentDiagnosticResponse({ result }, prior?.resultId);
  const invalid = (reason: string) => new Error(`Invalid diagnostic reply for ${uri}: ${reason}`);
  if (result != null && typeof result === "object" && "error" in result) throw invalid("unexpected error field");
  if (decoded.outcome === "unchanged" && prior) {
    if (result != null && typeof result === "object" && "items" in result) {
      throw invalid("unchanged report must not include items");
    }
    return { kind: "unchanged" as const, resultId: prior.resultId, retainedItems: structuredClone(prior.items) };
  }
  if (decoded.outcome !== "full") throw invalid(decoded.reason ?? decoded.outcome);
  const items: Row[] = [];
  for (const item of decoded.items) {
    if (!isDiagnostic(item)) throw invalid(`malformed diagnostic at index ${items.length}`);
    items.push(item);
  }
  return { kind: "full" as const, items, decoded };
}

/** One active client per stdio connection. Never interpret silence or a retry as a clean document. */
export function createDiagnosticPulls(
  connection: Pick<MessageConnection, "sendRequest">,
  child: Pick<ChildProcess, "once" | "off">,
  getStderr: () => string,
) {
  const previous = new Map<string, FullDiagnosticPull>();

  async function request(uri: string, timeoutMs: number, previousResultId?: string) {
    const cancellation = new CancellationTokenSource();
    let timer: NodeJS.Timeout;
    let onExit: (code: number | null, signal: string | null) => void;
    const interrupted = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Diagnostic pull timed out for ${uri}: ${getStderr()}`));
        cancellation.cancel();
      }, timeoutMs);
      onExit = (code, signal) =>
        reject(new Error(`Server exited during diagnostic pull for ${uri} (code=${code} signal=${signal}): ${getStderr()}`));
      child.once("exit", onExit);
    });
    try {
      return await Promise.race([
        connection.sendRequest("textDocument/diagnostic", documentDiagnosticParams(uri, previousResultId), cancellation.token),
        interrupted,
      ]);
    } finally {
      clearTimeout(timer);
      child.off("exit", onExit);
      cancellation.dispose();
    }
  }

  /** One fresh query, never a polling loop. A full report need not offer reuse. */
  async function pullDiagnostics(uri: string, timeoutMs = 5000): Promise<Row[]> {
    const result = await request(uri, timeoutMs);
    const report = decodePull(uri, result, undefined);
    if (report.kind !== "full") throw new Error(`Expected fresh full diagnostics for ${uri}`);
    previous.delete(uri);
    return report.items;
  }

  /** For cycles testing result IDs. Reuse must be explicitly requested for the same URI and client. */
  async function pullDiagnosticReport(
    uri: string,
    previousResultId?: string,
    { retrigger = false, timeoutMs = 30_000 } = {},
  ): Promise<DiagnosticPull> {
    const baseline = previous.get(uri);
    if (previousResultId !== undefined && (!baseline || previousResultId !== baseline.resultId)) {
      throw new Error(`No matching prior diagnostic report for ${uri}`);
    }
    for (let attempt = 1; ; attempt++) {
      let result: unknown;
      try {
        result = await request(uri, timeoutMs, previousResultId);
      } catch (error) {
        if (!retrigger || attempt >= 8 || !(error instanceof ResponseError)
          || error.code !== LSPErrorCodes.ServerCancelled || !DiagnosticServerCancellationData.is(error.data)
          || error.data.retriggerRequest !== true) throw error;
        await delay(20);
        continue;
      }
      if (previous.get(uri) !== baseline) {
        throw new Error(`Another pull superseded the diagnostic cycle for ${uri}`);
      }
      const report = decodePull(uri, result, previousResultId === undefined ? undefined : baseline);
      if (report.kind === "unchanged") return report;
      const resultId: string = requireInitialDiagnosticPullForCycle(report.decoded);
      const full: FullDiagnosticPull = { kind: "full", items: report.items, resultId };
      previous.set(uri, structuredClone(full));
      return full;
    }
  }

  return { pullDiagnostics, pullDiagnosticReport };
}

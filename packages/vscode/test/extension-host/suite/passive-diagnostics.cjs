const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { Worker } = require("node:worker_threads");
const { parseDiagnosticProviderSettlement } = require("../diagnostic-provider-settlement.cjs");

// Keep the diagnostic's claim separate from the text under its reported
// range. A stale message and a stale range can each look plausible alone.
function diagnosticRows(document, diagnostics) {
  return diagnostics.filter(row => row.source === "aurelia").map(row => ({
    code: row.code?.value ?? row.code,
    name: /"([^"]+)"/u.exec(row.message)?.[1],
    token: document.getText(row.range),
    start: document.offsetAt(row.range.start),
    end: document.offsetAt(row.range.end),
  })).sort((a, b) => a.start - b.start);
}

function expectedRows(source, ...names) {
  return names.map(name => {
    const literal = "${" + name + "}";
    const index = source.indexOf(literal);
    assert(index >= 0 && index === source.lastIndexOf(literal), "Expected one interpolation of " + name);
    const start = index + 2;
    return { code: "missing-expression-member", name, token: name, start, end: start + name.length };
  });
}

// Observe the existing Worker's traffic. No RPC, watcher, refresh or
// command from the test may stand in for background input delivery.
function observeWorker(vscode, target, events) {
  const observation = "aurelia-ls:extension-host-observation";
  const post = Worker.prototype.postMessage;
  const pending = new Map();
  // Keep the equality relation local to this one URI and Worker. Never log
  // server-issued IDs, or use a digest that could alias two distinct values.
  const resultTokens = new Map();
  function token(id) {
    if (typeof id !== "string" || !id.length) return null;
    if (!resultTokens.has(id)) resultTokens.set(id, resultTokens.size + 1);
    return resultTokens.get(id);
  }
  const same = uri => typeof uri === "string" && vscode.Uri.parse(uri).toString() === target;
  let worker;
  const retired = () => events.push({ phase: "invalid", reason: "target Worker exited" });
  function provider(event) {
    if (event.source !== "language-client-provider" || event.operation !== "diagnostics" || event.uri !== target) return;
    const receipt = { ...event };
    delete receipt.epochMilliseconds;
    delete receipt.monotonicMilliseconds;
    events.push(receipt);
  }
  function receive(message) {
    if (message?.method === "aurelia/analysisChanged") {
      events.push({
        phase: "analysis", kind: message.params.changeKind,
        sources: message.params.changedSourceUris?.map(uri => vscode.Uri.parse(uri).toString()),
      });
    } else if (message?.method === "workspace/diagnostic/refresh") {
      events.push({ phase: "refresh" });
    } else if (message?.jsonrpc === "2.0" && message.method == null && pending.has(message.id)
      && ("result" in message || "error" in message)) {
      const { phase, request } = pending.get(message.id);
      pending.delete(message.id);
      const result = message.result;
      if (phase === "ownership") {
        if (result?.answer?.result === "answered" && same(result.sourceUri)) {
          events.push({
            phase, request, owned: result.templateOwned,
            owners: result.owners.map(owner => owner.projectPath),
            projects: result.owners.map(owner => owner.projectKey),
          });
        }
      } else {
        events.push({
          phase, request, kind: result?.kind, count: result?.items?.length, error: message.error?.code,
          identified: typeof result?.resultId === "string" && result.resultId.length > 0,
          resultToken: token(result?.resultId),
        });
      }
    }
  }
  function observeSend(message, ...rest) {
    const method = message?.method;
    const params = message?.params;
    if ((method === "textDocument/diagnostic" && same(params?.textDocument?.uri))
      || (method === "aurelia/sourceOwnership" && same(params?.uri))) {
      if (worker == null) {
        worker = this;
        worker.prependListener("message", receive);
        worker.once("exit", retired);
        events.push({ phase: "worker", thread: worker.threadId });
      }
      if (worker !== this) events.push({ phase: "invalid", reason: "target Worker replaced" });
      pending.set(message.id, {
        phase: method === "aurelia/sourceOwnership" ? "ownership" : "reply",
        request: events.push({ phase: "sent", method, id: message.id, previousToken: token(params.previousResultId) }) - 1,
      });
    }
    if (this === worker && method === "workspace/didChangeWatchedFiles") {
      for (const change of params.changes) {
        events.push({ phase: "watch", uri: vscode.Uri.parse(change.uri).toString(), type: change.type });
      }
    }
    return post.call(this, message, ...rest);
  }
  process.on(observation, provider);
  Worker.prototype.postMessage = observeSend;
  return () => {
    Worker.prototype.postMessage = post;
    worker?.off("message", receive);
    worker?.off("exit", retired);
    process.off(observation, provider);
  };
}

// observeWorker records only this target. Bind a serialized provider attempt
// to exactly one wire request and its indexed reply before SDK conversion.
function diagnosticPull(events, request) {
  if (request < 0) return null;
  const end = events.findIndex((event, index) => index > request
    && event.phase === "response" && event.observationId === events[request].observationId);
  if (end < 0) return null;
  let sent = -1;
  let reply = -1;
  for (let i = request + 1; i < end; i++) {
    const event = events[i];
    if (event.phase === "sent" && event.method === "textDocument/diagnostic") {
      if (sent !== -1) return null;
      sent = i;
    } else if (event.phase === "reply" && sent >= 0 && event.request === sent) {
      if (reply !== -1 || !event.identified || event.error != null) return null;
      reply = i;
    }
  }
  return reply < 0 ? null : { sent: events[sent], reply: events[reply], response: events[end], end };
}

// Only a closed owner edit can use this ordering. Another refresh has
// already pulled the new bytes *after the write* but before the matching
// watch wave's refresh. Which side of the watch the full reply arrived
// on is immaterial. The SDK publishes full, then revalidates exactly
// that result and leaves the collection alone. Missing evidence retains
// the normal post-refresh full-report requirement.
function confirmedRepair(events, start, barrier, uri, version, expected) {
  const provider = event => event.phase === "request" && event.source === "language-client-provider"
    && event.operation === "diagnostics" && event.uri === uri;
  const previous = events.findLastIndex((event, i) => i >= start && i < barrier && provider(event));
  if (previous < 0 || events[previous].documentVersion !== version) return null;
  const { inputRevision } = events[previous];
  if (!Number.isSafeInteger(inputRevision) || inputRevision < 0) return null;
  const full = diagnosticPull(events, previous);
  if (!full || full.response.reportKind !== "full" || full.reply.kind !== "full"
    || full.reply.count !== expected.length || full.response.itemCount !== full.reply.count) return null;
  const id = full.reply.resultToken;
  if (!Number.isSafeInteger(id) || id <= 0 || id === full.sent.previousToken) return null;
  const published = events.findIndex((event, i) =>
    i > full.end && event.phase === "collection" && isDeepStrictEqual(event.rows, expected));
  if (published < 0) return null;

  // The shared parser still validates every cancellation, version and
  // provider terminal. A later full report supersedes this ID entirely.
  let confirmedBy;
  for (let i = barrier; i < events.length; i++) {
    const request = events[i];
    if (!provider(request)) continue;
    const response = events.find(event => event.phase === "response" && event.observationId === request.observationId);
    if (!response) continue;
    if (response.reportKind === "full") break;
    const reuse = diagnosticPull(events, i);
    if (i <= published || request.documentVersion !== version || request.inputRevision !== inputRevision
      || !reuse || response.reportKind !== "unChanged" || reuse.reply.kind !== "unchanged"
      || reuse.reply.count !== undefined || reuse.sent.previousToken !== id || reuse.reply.resultToken !== id) return null;
    confirmedBy ??= response.observationId;
  }
  return confirmedBy == null ? null : { previous, confirmedBy };
}

// A phase with no new result stays pending, even if the collection already
// looks right. An excluded file and a repaired member are different proofs.
function passiveSettlement(events, { start, input, uri, version, owners, expected, retained, undoFrom }) {
  const invalid = events.find(event => event.phase === "invalid");
  if (invalid) throw new Error(invalid.reason);
  if (undoFrom != null) {
    // Command completion is not an edit receipt. Accept the event on either
    // side of that boundary, but never borrow an earlier ownership or pull.
    const changes = events.slice(start).filter(event => event.phase === "undo-change");
    if (!changes.length) return null;
    assert.equal(changes.length, 1, "Expected exactly one Undo transition");
    const [change] = changes;
    assert(change.undo && change.target && change.active && change.restored, "Wrong Undo reason, document, focus or text");
    assert.equal(change.version, undoFrom + 1, "Undo skipped a version");
    start = events.indexOf(change);
    version = change.version;
  }
  const find = (from, phase, match = () => true) =>
    events.findIndex((event, i) => i >= from && event.phase === phase && match(event));
  if (retained) {
    const erased = find(start, "collection", event => !event.rows.some(row => isDeepStrictEqual(row, retained)));
    assert.equal(erased, -1, "Repair must not clear the unrelated marker");
  }
  let wave = start;
  let barrier = start;
  let overlap = null;
  if (input != null) {
    const watch = find(start, "watch", event => event.uri === input);
    if (watch < 0) return null;
    // When a known edit coalesces with an unscoped invalidation the
    // server sends [] rather than a partial list. A nonempty list must
    // still name this input. Both paths need the fresh proofs below.
    wave = find(watch, "analysis", event => event.kind === "topology"
      || (event.kind === "source-text" && Array.isArray(event.sources)
        && (event.sources.length === 0 || event.sources.includes(input))));
    if (wave < 0) return null;
    barrier = find(wave, "refresh");
    if (barrier < 0) return null;
    if (retained) overlap = confirmedRepair(events, start, barrier, uri, version, expected);
  }
  const cursor = overlap?.previous ?? barrier;
  const parsed = parseDiagnosticProviderSettlement(events, uri, version, cursor);
  if (parsed.error) throw new Error(parsed.error);
  const full = parsed.settlement;
  if (!full || full.itemCount !== expected.length || parsed.trace.at(-1).phase !== "response") return null;
  const request = find(cursor, "request", event => event.observationId === full.observationId);
  const pull = diagnosticPull(events, request);
  if (!pull || pull.reply.kind !== "full" || pull.reply.count !== full.itemCount) return null;
  const owner = events.findLast(event => event.phase === "ownership" && event.request >= wave);
  if (owner?.owned !== (owners.length > 0) || !isDeepStrictEqual(owner.owners, owners)) return null;
  const sent = events[owner.request];
  if (sent?.phase !== "sent" || sent.method !== "aurelia/sourceOwnership" || owner.request >= events.indexOf(owner)) return null;
  const published = find(pull.end, "collection", event => isDeepStrictEqual(event.rows, expected));
  if (published < 0) return null;
  const firstMatch = find(start, "collection", event => isDeepStrictEqual(event.rows, expected));
  for (const event of events.slice(firstMatch)) {
    if (event.phase === "collection") assert.deepEqual(event.rows, expected, "A settled collection regressed");
  }
  return {
    observationId: full.observationId, version, owners, published,
    confirmedBy: request < barrier ? overlap.confirmedBy : undefined,
    lastResponse: parsed.trace.at(-1).observationId,
  };
}

module.exports = { diagnosticRows, expectedRows, observeWorker, passiveSettlement };

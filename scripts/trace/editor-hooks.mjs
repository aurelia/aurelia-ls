// Diagnostic client only. Fail if an instrumentation site moves. Observe
// the product's own read/attempt identities; never key work by token or URI.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

function instrument(source, needle, replacement) {
  assert.equal(source.split(needle).length, 2, "Editor trace site changed: " + needle);
  return source.replace(needle, () => replacement);
}

export function clientRecorder(output) {
  return {
    name: "editor-request-trace",
    setup(builder) {
      // Shared only by the three diagnostic copies below.
      builder.onResolve({ filter: /^editor-trace-state$/ }, () => ({ path: "state", namespace: "editor-trace" }));
      builder.onLoad({ filter: /.*/, namespace: "editor-trace" }, () => ({ contents: `
        import { AsyncLocalStorage } from "node:async_hooks";
        import { writeFileSync } from "node:fs";
        const early = new AsyncLocalStorage();
        const timebase = () => Number(process.hrtime.bigint()) / 1e6 - performance.now();
        const start = timebase();
        const replies = new Map();
        let dropped = 0;
        export function enter(since, run) {
          return early.run(since, run);
        }
        export function observe(read) {
          read.beforeSDK = early.getStore();
          read.intervals = [];
        }
        export function wait(read, interval) {
          if (read.intervals.length >= 32) { dropped++; return; }
          read.intervals.push({ start: interval.since, end: performance.now(), reason: interval.reason });
        }
        export function reply(worker, message) {
          if (!Number.isSafeInteger(message?.id) || message.method != null
              || !("result" in message || "error" in message)) return;
          const key = worker + ":" + message.id;
          if (replies.size >= 1024 || replies.has(key)) { dropped++; return; }
          replies.set(key, performance.now());
        }
        export function finish(rows, at) {
          const reads = rows.map(r => ({
            logicalRequest: r.ordinal, start: r.start, end: r.end, beforeSDK: r.beforeSDK,
            intervals: r.intervals,
            attempts: r.attempts.map(a => ({
              admitted: a.admitted, sent: a.sent, posted: a.wire?.posted,
              worker: a.wire?.worker, id: a.wire?.id,
              received: a.wire && replies.get(a.wire.worker + ":" + a.wire.id),
              settled: a.settled, converted: a.sdkResult,
            })),
          }));
          writeFileSync(${JSON.stringify(output)}, JSON.stringify({
            timebase: start, drift: timebase()-start, at, dropped, reads,
          }), { flag:"wx" });
        }` }));
      builder.onLoad({ filter: /[/\\](queued-hover|editor-request-timing|worker-transport)\.js$/ }, ({ path: file }) => {
        let source = readFileSync(file, "utf8");
        const replace = (needle, replacement) => { source = instrument(source, needle, replacement); };
        switch (path.basename(file)) {
          case "queued-hover.js":
            replace("const { version, languageId } = document;", "const since = performance.now(); const { version, languageId } = document;");
            replace("await sdk.provideHover(document, position, gesture.token)",
              "await trace.enter(since, () => sdk.provideHover(document, position, gesture.token))");
            break;
          case "editor-request-timing.js":
            replace("this.#rows.push(read);", "this.#rows.push(read); trace.observe(read);");
            replace("delete read.waiting;", "trace.wait(read, waiting); delete read.waiting;");
            replace("const recent = this.#rows.map(", "trace.finish(this.#rows, at); const recent = this.#rows.map(");
            break;
          case "worker-transport.js":
            replace("#handleProgress = (message) => {", "#handleProgress = (message) => { trace.reply(this.#workerInstance, message);");
            break;
        }
        return { contents: 'import * as trace from "editor-trace-state";\n' + source, loader: "js" };
      });
    },
  };
}

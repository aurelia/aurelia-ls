// Count calls in the server isolate only. No instrumentation in the normal
// server, no event-stream logging of source text or paths, no host mock.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { workerData } from "node:worker_threads";

const { entry, root, control } = workerData;
const targets = new Set();
let calls = {};

function counted(method, original) {
  return function (file, ...args) {
    let result;
    try {
      result = Reflect.apply(original, this, [file, ...args]);
      return result;
    } finally {
      const key = typeof file === "string" ? path.resolve(file) : "";
      const relative = key ? path.relative(root, key) : "..";
      const scope = relative.startsWith("packages" + path.sep) ? "siblings" : relative.startsWith("apps" + path.sep) ? "app"
        : relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative) ? "external" : "workspace";
      const group = calls[scope] ??= {};
      const kind = method === "existsSync" && result === false ? "absent" : method;
      group[kind] = (group[kind] ?? 0) + 1;
      targets.add(`${method}:${key}`);
    }
  };
}

for (const name of ["readFileSync", "existsSync", "statSync", "lstatSync", "readdirSync", "accessSync"]) {
  fs[name] = counted(name, fs[name]);
}
fs.realpathSync.native = counted("realpathSync.native", fs.realpathSync.native);
syncBuiltinESMExports();

control.on("message", () => {
  control.postMessage({ calls, distinct: targets.size });
  calls = {};
  targets.clear();
});
control.unref();

await import(pathToFileURL(entry).href);

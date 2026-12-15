import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Entry detection for Node scripts that are also imported as libraries. */
export function isCliEntry(meta, invocation = process) {
  if (meta.main != null) return meta.main;

  // Early Node 22 lacks import.meta.main. The loader resolves links, while
  // argv can retain a checkout alias. Under eval, argv[1] is just user data.
  const entry = invocation.argv[1];
  if (!entry || invocation.execArgv.some((arg, index, args) =>
    arg === "-e" || arg === "-pe" || arg === "--eval" || arg.startsWith("--eval=")
    || arg.startsWith("--print=")
    || ((arg === "-p" || arg === "--print") && args[index + 1]?.startsWith("-") === false))) {
    return false;
  }
  return existsSync(entry) && realpathSync(entry) === realpathSync(fileURLToPath(meta.url));
}

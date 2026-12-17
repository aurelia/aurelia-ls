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
  // Match the loader’s physical path even when Windows argv uses an 8.3 name.
  return existsSync(entry) && realpathSync.native(entry) === realpathSync.native(fileURLToPath(meta.url));
}

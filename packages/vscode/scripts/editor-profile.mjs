import { join } from "node:path";

/** Installers, test hosts and ordinary workbenches must agree on disposable storage. */
export function editorProfileArguments(userDataDirectory, extensionsDirectory, resolvedVersion) {
  const args = [
    `--user-data-dir=${userDataDirectory}`,
    `--extensions-dir=${extensionsDirectory}`,
  ];
  // Current Code can share application storage across otherwise independent
  // user-data directories. Our 1.91.0 control has no such store or CLI option.
  if (resolvedVersion !== "1.91.0") {
    args.push(`--shared-data-dir=${join(userDataDirectory, "shared-data")}`);
  }
  return args;
}

import path from 'node:path';
import type { SemanticWorkspaceDescriptor } from '@aurelia-ls/semantic-runtime';

export interface TaskWorkspace {
  readonly workspaceRoot: string;
  readonly projectRootHints?: readonly string[];
  readonly excludedWorkspaceRoots?: readonly string[];
}

/** Carry only discovery inputs into another operation, not a cursor, file,
 * project selection or edit intent. A projectKey is not a workspace boundary. */
export function taskWorkspace(input: TaskWorkspace): TaskWorkspace {
  const { workspaceRoot, projectRootHints, excludedWorkspaceRoots } = input;
  return {
    workspaceRoot,
    ...(projectRootHints?.length ? { projectRootHints } : {}),
    ...(excludedWorkspaceRoots?.length ? { excludedWorkspaceRoots } : {}),
  };
}

/** Normalize once through the same SR authority as the expert transport.
 * Issued calls work independently of the client's current directory. */
export function selectedWorkspace(descriptor: SemanticWorkspaceDescriptor): TaskWorkspace {
  const { workspaceRoot, projectTopology, excludedWorkspaceRoots } = descriptor;
  // The root stays absolute. Avoid copying a long host prefix for every
  // hint, exclusion and row-specific follow-up in the same response.
  const relative = (file: string) => path.relative(workspaceRoot, file).split(path.sep).join('/') || '.';
  return taskWorkspace({
    workspaceRoot, excludedWorkspaceRoots: excludedWorkspaceRoots.map(relative),
    projectRootHints: projectTopology.kind === 'discover' ? projectTopology.projectRootHints.map(relative) : undefined,
  });
}

/** Project and file lists issue a complete map call per row. The issuer
 * budgets raw rows, not their follow-ups. Limit repeated workspace inputs
 * to roughly 4 KiB before asking for the page; never slice after paging. */
export function mapSelectorBudget(input: TaskWorkspace, policy: { maxSize: number; maxRowsJsonBytes: number }) {
  const size = Buffer.byteLength(JSON.stringify(taskWorkspace(input)));
  return { ...policy, maxSize: Math.min(policy.maxSize, Math.max(1, Math.floor(4096 / size))) };
}

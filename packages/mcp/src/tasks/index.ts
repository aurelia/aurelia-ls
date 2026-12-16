import path from 'node:path';
import { z } from 'zod/v4';
import {
  LATEST_ROUTER_MIGRATION_TARGET,
  SEMANTIC_FRAMEWORK_TARGETS,
  SEMANTIC_ROUTER_MIGRATION_KINDS,
  SEMANTIC_ROUTER_MIGRATION_STATUSES,
  SEMANTIC_ROUTER_MIGRATION_TARGETS,
  SemanticRuntimeAnswerCoverage,
  SemanticRuntimeAnswerSelection,
  type ManagedSemanticWorkspaceOperationContext as Context,
  type SemanticRuntimeAnswer,
} from '@aurelia-ls/semantic-runtime';
import type { SemanticRuntimeSessionRegistry } from '../session-registry.js';
import { defineAureliaOperation as operation, projectAureliaMcpToolResult, type AureliaToolOperation } from '../tools.js';
import { oneLine } from '../router-migration.js';
import { checkTask, explainTask, renameTask } from './source.js';
import { frameworkTask } from './framework.js';
import { routerTask } from './router.js';
import { guidanceTasks } from './guidance.js';

interface ProjectInput {
  readonly workspaceRoot: string;
  readonly projectKey?: string;
  readonly filePath?: string;
}

interface TaskResult {
  readonly answer: SemanticRuntimeAnswer<unknown>;
  readonly text: string;
}

type Task<T> = (context: Context, key: string, input: T) => TaskResult | Promise<TaskResult>;

function selectProject(context: Context, input: ProjectInput): string | TaskResult {
  const { projectKey, filePath } = input;
  if (projectKey && !filePath) return projectKey;
  // Never pick the first candidate in a multi-app workspace. Resolve the file
  // through the same admission plan and transaction as the subsequent read.
  const source = filePath ? context.runtime.authoredSourceOwnership({
    sourceFilePath: filePath, inquiryProfile: 'mcp-orientation',
  }) : undefined;
  const map = source ? undefined : context.runtime.summary({ projectPage: { size: 12 } });
  const basis = source ?? map!;
  const owners = source?.value.owners.map(owner => ({ projectKey: owner.projectKey, rootDir: owner.projectRootDir }))
    ?? (map!.value.appCandidates.length ? map!.value.appCandidates : map!.value.projects)
      .map(row => ({ projectKey: row.projectKey, rootDir: row.rootDir }));
  if (projectKey && owners.some(row => row.projectKey === projectKey)) return projectKey;
  if (!projectKey && owners.length === 1) return owners[0]!.projectKey;
  const summary = source && (!owners.length || projectKey)
    ? 'No matching authored source owner. Check the workspace-relative file and project key.'
    : 'Select the project with projectKey or a workspace-relative filePath.';
  const choices = owners.slice(0, 12);
  return {
    answer: {
      schemaVersion: basis.schemaVersion, result: basis.result, analysisBasis: basis.analysisBasis,
      selection: owners.length > 1 && !projectKey ? SemanticRuntimeAnswerSelection.Ambiguous : SemanticRuntimeAnswerSelection.Absent,
      coverage: SemanticRuntimeAnswerCoverage.NotApplicable, summary,
      value: { choices, filePath, more: owners.length > choices.length || !!map?.page?.nextCursor },
    },
    text: [summary, ...choices.map(row => 'Project: ' + JSON.stringify(row))].map(oneLine).join('\n'),
  };
}

const file = z.string().min(1).describe('File path relative to workspaceRoot, or absolute.');
const project = {
  workspaceRoot: z.string().refine(value => path.isAbsolute(value), 'Expected an absolute workspaceRoot.')
    .describe('Absolute workspace or app root.'),
  projectKey: z.string().min(1).optional().describe('Only needed to disambiguate projects.'),
};
const position = {
  ...project, filePath: file,
  line: z.number().int().nonnegative().describe('Zero-based source line.'),
  character: z.number().int().nonnegative().describe('Zero-based UTF-16 column on the token.'),
};
const page = z.object({
  size: z.number().int().nonnegative().optional().describe('Page size, 0 for totals.'),
  cursor: z.string().max(512).optional().describe('Opaque cursor from this request.'),
}).strict().optional().describe('Optional page. Follow nextCall; restart after edits.');

export function aureliaTaskOperations(sessions: SemanticRuntimeSessionRegistry): readonly AureliaToolOperation[] {
  function run<T extends ProjectInput>(name: string, task: Task<T>) {
    return async (input: T) => {
      const filePath = input.filePath ? path.resolve(input.workspaceRoot, input.filePath) : undefined;
      return sessions.run({ workspaceRoot: input.workspaceRoot }, async (context, workspaceDescriptor) => {
        const scope = { ...input, workspaceRoot: workspaceDescriptor.workspaceRoot, filePath };
        // A selected app's migration may contain observed dependencies
        // authored by another project. SR validates this filter against
        // the inventory itself, not just the file's authoring scope.
        const selected = name === 'aurelia_router_migration' && scope.projectKey
          ? scope.projectKey : selectProject(context, scope);
        const { answer, text } = typeof selected === 'string' ? await task(context, selected, scope) : selected;
        const { continuations: _expertOnly, value, ...envelope } = answer;
        return projectAureliaMcpToolResult({
          tool: name, workspaceRoot: workspaceDescriptor.workspaceRoot, workspaceDescriptor,
          generatedAt: new Date().toISOString(),
          value: { ...envelope, value: { ...(typeof selected === 'string' ? { projectKey: selected } : {}), ...value as object } },
        }, text);
      });
    };
  }
  return [
    operation('aurelia_rename', 'Find references or plan a rename',
      'Find Aurelia references across TypeScript and HTML, or preview rename edits and explicit public aliases. No writes.',
      { ...position, page, newName: z.string().min(1).optional().describe('Proposed name. Omit for references.') },
      run('aurelia_rename', renameTask)),
    operation('aurelia_explain', 'Explain a template token',
      'Inspect a binding, event, member, custom element, attribute or route at a template cursor.',
      position, run('aurelia_explain', explainTask)),
    operation('aurelia_check', 'Check saved sources',
      'Check a project or file for Aurelia template and TypeScript diagnostics after edits.',
      { ...project, filePath: file.optional().describe('Limit diagnostics to this file.'), page },
      run('aurelia_check', checkTask)),
    operation('aurelia_framework', 'Review framework versions',
      'Identify installed packages and active compiler rules. Compare a release or development profile without switching.',
      { ...project, filePath: file.optional().describe('Select the project owning this file. Reviews the entire project.'),
        compareTo: z.enum(['installed', ...SEMANTIC_FRAMEWORK_TARGETS]).optional().describe('Optional comparison profile.'), page },
      run('aurelia_framework', frameworkTask)),
    operation('aurelia_router_migration', 'Review router migration',
      'Compare template links, calls and guard redirects with an unpublished router proposal. Use siteId alone for a read-only change review across mounts and old URLs.',
      { ...project, filePath: file.optional().describe('Filter to navigation in one file.'),
        offset: z.number().int().nonnegative().optional().describe('UTF-16 offset in filePath.'),
        compareTo: z.enum(SEMANTIC_ROUTER_MIGRATION_TARGETS).describe(`Pinned target; latest: ${LATEST_ROUTER_MIGRATION_TARGET}.`),
        kind: z.enum(SEMANTIC_ROUTER_MIGRATION_KINDS).optional().describe('Filter by operation family.'),
        status: z.enum(SEMANTIC_ROUTER_MIGRATION_STATUSES).optional().describe('Filter by placement outcome.'),
        siteId: z.string().min(1).max(128).optional().describe('Use alone to inspect every placement and review a possible source change. No writes.'),
        detail: z.literal('full').optional().describe('Use full with siteId only. Follow proofCall for detailed destinations and their declarations.'),
        rowId: z.string().min(1).max(128).optional().describe('Inspect one placement with the returned rowId.'),
        page },
      run('aurelia_router_migration', routerTask)),
    ...guidanceTasks(),
  ];
}

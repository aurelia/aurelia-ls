import path from 'node:path';
import { z } from 'zod/v4';
import {
  LATEST_ROUTER_MIGRATION_TARGET,
  SEMANTIC_FRAMEWORK_TARGETS,
  SEMANTIC_ROUTER_MIGRATION_KINDS,
  SEMANTIC_ROUTER_MIGRATION_STATUSES,
  SEMANTIC_ROUTER_MIGRATION_TARGETS,
  type ManagedSemanticWorkspaceOperationContext as Context,
  type SemanticAuthoredSourceOwner,
} from '@aurelia-ls/semantic-runtime';
import type { SemanticRuntimeSessionRegistry } from '../session-registry.js';
import { defineAureliaOperation as operation, projectAureliaMcpToolResult, type AureliaToolOperation } from '../tools.js';
import { checkTask, explainTask, renameTask } from './source.js';
import { frameworkTask } from './framework.js';
import { routerTask } from './router.js';
import { guidanceTasks } from './guidance.js';
import { mapTask } from './map.js';
import { selectProject, type ProjectInput, type TaskResult } from './selection.js';

type Task<T> = (context: Context, key: string, input: T, owner?: SemanticAuthoredSourceOwner) => TaskResult | Promise<TaskResult>;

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
          ? { projectKey: scope.projectKey } : selectProject(context, scope, name);
        const { answer, text } = 'answer' in selected ? selected
          : await task(context, selected.projectKey, scope, selected.owner);
        const { continuations: _expertOnly, value, ...envelope } = answer;
        return projectAureliaMcpToolResult({
          tool: name, workspaceRoot: workspaceDescriptor.workspaceRoot, workspaceDescriptor,
          generatedAt: new Date().toISOString(),
          value: { ...envelope, value: { ...('projectKey' in selected ? { projectKey: selected.projectKey } : {}), ...value as object } },
        }, text);
      });
    };
  }
  return [
    operation('aurelia_map', 'Find projects, features and files',
      'Find a project or trace an Aurelia feature through routes, templates, declarations and registrations. Give a filePath to see its owner and related sources.',
      { ...project, filePath: file.optional(),
        view: z.enum(['projects', 'features', 'files']).optional()
          .describe('Omit to orient. Browse all projects (or file owners), project features or admitted files.'),
        query: z.string().trim().min(1).max(160).optional().describe('Filter features by name, route or source path.'),
        page },
      run('aurelia_map', mapTask)),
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

import path from 'node:path';
import { z } from 'zod/v4';
import {
  CANDIDATE_PROFILE, FREEZE_PROFILE,
  SemanticRuntimeAnswerResult,
  SEMANTIC_FRAMEWORK_TARGETS,
  SEMANTIC_ROUTER_MIGRATION_KINDS,
  SEMANTIC_ROUTER_MIGRATION_STATUSES,
  SEMANTIC_MIGRATION_AREAS,
  type ManagedSemanticWorkspaceOperationContext as Context,
} from '@aurelia-ls/semantic-runtime';
import type { SemanticRuntimeSessionRegistry } from '../session-registry.js';
import { packageNameSchema } from '../tool-schemas.js';
import { defineAureliaOperation as operation, projectAureliaMcpToolResult, type AureliaToolOperation } from '../tools.js';
import { createCheckTask, validateCheck } from './check.js';
import { explainTask, renameTask, validateExplain, validateRename } from './source.js';
import { taskWorkspace, selectedWorkspace } from './scope.js';
import { selectedConfiguration, withConfigurationNotice } from './configuration.js';
import { frameworkTask, validateFramework } from './framework.js';
import { migrationTask, validateMigration } from './migration.js';
import { guidanceTasks } from './guidance.js';
import { mapTask } from './map.js';
import { selectProject, validateMap, type ProjectInput, type SelectedSource } from './selection.js';
import type { TaskResult } from './result.js';

type Prepared = TaskResult & { readonly validated?: () => void };
type Task<T> = (context: Context, key: string, input: T, source?: SelectedSource) => Prepared | Promise<Prepared>;

const file = z.string().min(1).describe('File path relative to workspaceRoot, or absolute.');
const project = {
  workspaceRoot: z.string().refine(value => path.isAbsolute(value), 'Expected an absolute workspaceRoot.')
    .describe('Absolute workspace or app root.'),
  projectRootHints: z.array(z.string().min(1)).optional().describe('Additional project roots under workspaceRoot.'),
  excludedWorkspaceRoots: z.array(z.string().min(1)).optional().describe('Exclude subtrees from source discovery. Editor settings are not inherited.'),
  projectKey: z.string().min(1).optional().describe('Only needed to disambiguate projects.'),
};
const atCursor = ' Supply filePath with either offset or both line and character, never both forms.';
const position = {
  ...project, filePath: file,
  offset: z.number().int().nonnegative().optional().describe('Saved UTF-16 offset including BOM and original line endings. Or give line and character.'),
  line: z.number().int().nonnegative().optional().describe('Zero-based line with character. Omit for offset.'),
  character: z.number().int().nonnegative().optional().describe('Zero-based UTF-16 column on the token.'),
};
const page = z.object({
  size: z.number().int().nonnegative().optional().describe('Page size, 0 for totals.'),
  cursor: z.string().max(512).optional().describe('Opaque cursor from this request.'),
}).strict().optional().describe('Optional page. Follow nextCall; restart after edits.');

export function aureliaTaskOperations(sessions: SemanticRuntimeSessionRegistry): readonly AureliaToolOperation[] {
  function run<T extends ProjectInput>(name: string, task: Task<T>, validate?: (input: T) => void) {
    return async (input: T) => {
      // Validate combinations before a missing or ambiguous project can mask a bad request.
      validate?.(input);
      const filePath = input.filePath ? path.resolve(input.workspaceRoot, input.filePath) : undefined;
      const response = await sessions.run(taskWorkspace(input), async (context, workspaceDescriptor) => {
        const scope = { ...input, ...selectedWorkspace(workspaceDescriptor), filePath };
        const selected = selectProject(context, scope, name);
        let prepared: Prepared;
        if ('answer' in selected) {
          prepared = selected;
        } else {
          prepared = await task(context, selected.projectKey, scope, selected.source);
          const route = name === 'aurelia_explain' && prepared.answer.value != null
            && typeof prepared.answer.value === 'object' && 'navigationContext' in prepared.answer.value;
          if (route || name === 'aurelia_migration' || name === 'aurelia_rename'
            || (name === 'aurelia_framework' && (!('view' in scope) || (scope.view !== 'build' && scope.view !== 'serve')))) {
            if (prepared.answer.result === SemanticRuntimeAnswerResult.Answered) {
              prepared = withConfigurationNotice(selectedConfiguration(context, selected.projectKey), scope, prepared);
            }
          }
        }
        const { answer, text, validated } = prepared;
        const { continuations: _expertOnly, value, ...envelope } = answer;
        const reply = projectAureliaMcpToolResult({
          tool: name, workspaceRoot: workspaceDescriptor.workspaceRoot, workspaceDescriptor,
          generatedAt: new Date().toISOString(),
          value: { ...envelope, value: { ...('projectKey' in selected ? { projectKey: selected.projectKey } : {}), ...value as object } },
        }, text);
        return { reply, validated };
      });
      response.validated?.();
      return response.reply;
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
      run('aurelia_map', mapTask, validateMap)),
    operation('aurelia_rename', 'Find references or plan a rename',
      'Find Aurelia references across TypeScript and HTML, or preview rename edits and explicit public aliases. No writes.'
        + atCursor + ' Follow candidateCall separately from nextCall. Only recheckCall repeats a plan.',
      { ...position, page, newName: z.string().min(1).optional().describe('Proposed name. Omit for references.'),
        view: z.literal('candidates').optional().describe('Follow candidateCall to page unproven locations separately. Never returns edits or verified references.'),
        expectedText: z.string().min(1).optional().describe('With newName, require this exact spelling under the cursor. Recheck the plan before editing.') },
      run('aurelia_rename', renameTask, validateRename)),
    operation('aurelia_explain', 'Explain a template token or navigation',
      'Inspect a saved template token, router call or route parameter read. On a form binding, distinguish collection changes from property writes. Trace getRouteParameters fields and local canLoad or loading inputs without assuming a hook ran. Use view=bindables on a component name for its public attributes.' + atCursor,
      { ...position, view: z.enum(['bindables', 'navigation']).optional()
        .describe('Bindables: public names, types and modes. Navigation: inspect active placements at this link or call, or saved examples at a parameter read.'),
        page: page.describe('Only for view=bindables or view=navigation. Follow nextCall; restart after edits.') },
      run('aurelia_explain', explainTask, validateExplain)),
    operation('aurelia_check', 'Check saved sources',
      'Check a project or file. Omit filePath to include consumers. Use aurelia.project.json for configuration issues, separate from app checks and baselines. Omit page for view=baseline and omit view with since.',
      { ...project, filePath: file.optional().describe('Workspace-relative or absolute. This file only, not its consumers.'),
        view: z.enum(['summary', 'baseline']).optional().describe('Omit for rows. Group with summary or take a baseline before edits (no page).'),
        since: z.string().min(1).max(128).optional().describe('Baseline ID from this session and scope. Omit view.'),
        page },
      run('aurelia_check', createCheckTask(), validateCheck)),
    operation('aurelia_framework', 'Identify the active framework',
      'Inspect active rules and targets, package evidence by importer (view=packages), or Vite build/serve settings. Use aurelia_migration to assess changes.',
      { ...project, filePath: file.optional().describe('Workspace-relative or absolute. Selects a project, not a row filter.'),
        view: z.enum(['build', 'serve', 'packages', 'rules']).optional().describe('Packages: installed evidence by importer. Rules: active project settings. Build/serve: saved Vite configuration, not actual output; omit page.'),
        packageName: packageNameSchema,
        page },
      run('aurelia_framework', frameworkTask, validateFramework)),
    operation('aurelia_migration', 'Assess migration to a framework target',
      `Compare current saved code with a target from aurelia_framework, not an earlier install. For either full preview, compare rules first and follow navigationCall for links, calls and old addresses. No writes.`,
      { ...project, compareTo: z.enum(['installed', ...SEMANTIC_FRAMEWORK_TARGETS])
          .describe(`Exact target, not a range. Use ${CANDIDATE_PROFILE} for the unreleased 2.0 candidate. The earlier preview is ${FREEZE_PROFILE}. Neither is RC.2 or GA.`),
        area: z.enum(SEMANTIC_MIGRATION_AREAS).optional().describe('Omit for all assessed areas. Navigation and historical router snapshots cover routing only.'),
        view: z.enum(['rules', 'navigation']).optional()
          .describe('Full targets default to rules. Use navigation explicitly for either full preview. Only the historical router snapshots default to navigation.'),
        filePath: file.optional().describe('Workspace-relative or absolute. Select authored sites here, not the files that mount them.'),
        status: z.enum(SEMANTIC_ROUTER_MIGRATION_STATUSES).optional().describe('Rule site or placement outcome. not-ours requires navigation.'),
        rowId: z.string().min(1).max(128).optional().describe('Inspect one returned rule finding or placement. Drop other filters.'),
        offset: z.number().int().nonnegative().optional().describe('Select sites containing this saved UTF-16 offset in filePath (end exclusive).'),
        kind: z.enum(SEMANTIC_ROUTER_MIGRATION_KINDS).optional().describe('Navigation: filter by operation family.'),
        siteId: z.string().min(1).max(128).optional().describe('Navigation: keep view, compareTo and projectKey, drop filters. Review across all mounts.'),
        detail: z.literal('full').optional().describe('Navigation: follow proofCall with siteId for full destinations and declarations.'),
        page },
      run('aurelia_migration', migrationTask, validateMigration)),
    ...guidanceTasks(),
  ];
}

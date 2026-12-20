import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod/v4';
import {
  aureliaBuildAppFeaturePromptText,
  aureliaInspectAppFeaturePromptText,
  aureliaOrientWorkspacePromptText,
} from './orientation.js';
import { registerScopedPrompt, request, scopeFields, workspaceRoot } from './prompt-scope.js';

interface PromptScope {
  workspaceRoot?: string;
  projectRootHints?: string[];
  excludedWorkspaceRoots?: string[];
  projectKey?: string;
}

function expertPrompt(scope: PromptScope, guidance: string) {
  const { workspaceRoot, projectRootHints, excludedWorkspaceRoots, projectKey } = scope;
  if (!workspaceRoot) {
    if (projectRootHints || excludedWorkspaceRoots || projectKey) {
      throw new McpError(ErrorCode.InvalidParams, 'Supply workspaceRoot with projectKey, projectRootHints or excludedWorkspaceRoots.');
    }
    return request([guidance]);
  }
  // An overview accepts discovery inputs, not projectKey. Choosing one of
  // its projects later must not silently widen this initial read.
  return request([
    'Start with this workspace scope:',
    JSON.stringify({ name: 'aurelia_workspace_overview', arguments: {
      workspaceRoot, projectRootHints, excludedWorkspaceRoots, projectPage: { size: 10 },
    } }),
    ...(projectKey ? [`Confirm projectKey ${JSON.stringify(projectKey)} before project calls. Do not silently substitute another project.`] : []),
    guidance,
  ]);
}

export function registerAureliaSemanticRuntimePrompts(server: McpServer): void {
  registerScopedPrompt(server,
    'aurelia_orient_workspace',
    {
      title: 'Orient To Aurelia Workspace',
      description: 'Guide an MCP client through the stable overview tools for an Aurelia workspace or monorepo app.',
      argsSchema: {
        workspaceRoot, ...scopeFields,
        includeRouter: z.string().optional().describe('Pass true when route/viewport facts are part of the question.'),
      },
    },
    args => expertPrompt(args, aureliaOrientWorkspacePromptText(args)),
  );

  registerScopedPrompt(server,
    'aurelia_inspect_app_feature',
    {
      title: 'Inspect Aurelia App Feature',
      description: 'Guide an MCP client through semantic-runtime app inspection for a feature or repair task.',
      argsSchema: {
        workspaceRoot, ...scopeFields,
        featureGoal: z.string().describe('Short description of the feature, issue, or slice under inspection.'),
        includeRouter: z.string().optional().describe('Pass true when route/viewport facts are part of the question.'),
        includeDiagnostics: z.string().optional().describe('Pass true when diagnostics should lead the inspection.'),
      },
    },
    args => expertPrompt(args, aureliaInspectAppFeaturePromptText(args)),
  );

  registerScopedPrompt(server,
    'aurelia_build_app_feature',
    {
      title: 'Build Aurelia App Feature',
      description: 'Guide an MCP client through low-boilerplate Aurelia feature planning, app inspection, and source edits.',
      argsSchema: {
        workspaceRoot: workspaceRoot.optional().describe('Absolute workspace root when modifying or inspecting an existing app.'),
        ...scopeFields,
        featureGoal: z.string().describe('Short description of the app feature or slice to build.'),
        focus: z.string().optional().describe('Optional task focus such as forms, state, routing, plugins, composition, or diagnostics.'),
        includeRouter: z.string().optional().describe('Pass true when route/viewport facts are part of the feature.'),
        includeDiagnostics: z.string().optional().describe('Pass true when the feature is repairing or extending an existing app with known issues.'),
      },
    },
    args => expertPrompt(args, aureliaBuildAppFeaturePromptText(args)),
  );
}

import { TypeSystemTypeScriptVersionRelation, type TypeSystemTypeScriptEnvironment } from '../type-system/typescript-environment.js';
import type { TypeSystemProject } from '../type-system/project.js';
import type { SemanticRuntimeTypeSystemTypeScriptEnvironmentSummary } from './contracts.js';

/** Project the checker epoch's TypeScript package relation into stable public API rows. */
export function semanticTypeScriptEnvironmentSummary(
  typeSystem: TypeSystemProject,
): SemanticRuntimeTypeSystemTypeScriptEnvironmentSummary {
  return semanticTypeScriptEnvironmentFromProfile(typeSystem.profile.typeScript);
}

export function semanticTypeScriptEnvironmentFromProfile(
  environment: TypeSystemTypeScriptEnvironment,
): SemanticRuntimeTypeSystemTypeScriptEnvironmentSummary {
  return {
    analyzer: {
      version: environment.analyzer.version,
      packageJsonPath: environment.analyzer.packageJsonPath,
    },
    workspace: environment.workspace == null
      ? null
      : {
        version: environment.workspace.version,
        packageJsonPath: environment.workspace.packageJsonPath,
      },
    versionRelation: environment.versionRelation,
  };
}

export function semanticTypeScriptEnvironmentDisplayText(
  environment: SemanticRuntimeTypeSystemTypeScriptEnvironmentSummary,
): string {
  // The workspace version comes from a manifest (possibly an npm alias).
  // Neither it nor the loaded API identifies the app's actual build command.
  const workspace = environment.workspace?.version ?? 'not-found';
  const identity = `TypeScript: analyzer=${environment.analyzer.version}; workspace=${workspace}; relation=${environment.versionRelation}.`;
  switch (environment.versionRelation) {
    case TypeSystemTypeScriptVersionRelation.SamePackage:
      return `${identity} The analyzer and workspace resolve the same TypeScript package.`;
    case TypeSystemTypeScriptVersionRelation.SameVersionDifferentPackage:
      return `${identity} The analyzer API and workspace manifest report the same version from different package paths.`;
    case TypeSystemTypeScriptVersionRelation.DifferentVersion:
      return `${identity} Diagnostics use the analyzer API. The workspace manifest may describe an alias. Verify version-sensitive findings with the app's build before editing.`;
    case TypeSystemTypeScriptVersionRelation.WorkspaceNotFound:
      return `${identity} No workspace TypeScript version was available. Diagnostics use the analyzer API.`;
  }
  return identity;
}

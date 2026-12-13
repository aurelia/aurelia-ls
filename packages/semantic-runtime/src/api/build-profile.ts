import type { SemanticRuntimeInquiryProfile } from '../telemetry/inquiry-profile.js';

export interface SemanticBuildProfileRequest {
  readonly projectKey: string;
  /** Standard Vite CLI defaults: production build or development server, with no --config override. */
  readonly command?: 'build' | 'serve';
  readonly inquiryProfile?: SemanticRuntimeInquiryProfile | null;
}

/** UTF-16 offsets in the admitted source file; the end is exclusive. */
export interface SemanticBuildSource {
  readonly filePath: string;
  readonly start: number;
  readonly end: number;
}

export interface SemanticBuildDiagnostic {
  readonly code: string;
  readonly severity: 'error' | 'warning' | 'info';
  readonly message: string;
  readonly source: SemanticBuildSource | null;
}

export interface SemanticBuildOptions {
  readonly compilationMode: 'strict' | 'compatible' | 'hybrid' | null;
  readonly runtimeConfiguration: 'preserve' | 'replace-explicit' | 'require-replaceable' | null;
  readonly compilerTarget: 'rc2' | 'post-rc2-preview' | null;
  readonly conventions: boolean | null;
  readonly frameworkLinks: boolean | null;
  /** First eight exact paths; null when unknown. Never infer actual JIT fallback from this list. */
  readonly runtimeTemplates: readonly string[] | null;
  readonly runtimeTemplateCount: number | null;
}

/** A static reading of the selected Vite configuration, not a build receipt or an installation check. */
export interface SemanticBuildProfile {
  readonly projectKey: string;
  readonly projectRoot: string;
  readonly command: 'build' | 'serve';
  readonly status: 'aot' | 'jit' | 'inactive' | 'unknown' | 'conflict';
  readonly configPath: string | null;
  readonly source: SemanticBuildSource | null;
  readonly providerModule: string | null;
  readonly providerImport: SemanticBuildSource | null;
  readonly options: SemanticBuildOptions | null;
  readonly diagnostics: readonly SemanticBuildDiagnostic[];
  readonly summary: string;
}

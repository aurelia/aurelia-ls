import path from 'node:path';
import type { SemanticAppTemplateCompilerHandoffResource } from '@aurelia-ls/semantic-runtime/browser-template';
import type { SemanticAotBuildAdvisory, SemanticAotBuildRequest } from './semantic-artifact-provider.js';
import { AotArtifactError } from './template-module-emitter.js';

type Resource = SemanticAppTemplateCompilerHandoffResource;
type Reason = Resource['reasons'][number];
type DiagnosticSite = Pick<AotArtifactError, 'id' | 'start' | 'end' | 'loc'> & { readonly label: string };

export interface DiagnosticInputs {
  readonly root: string;
  readonly host: { readFile(file: string): string | undefined };
}

/** Source offsets and the Vite location must describe the same input that failed to compile. */
export function diagnosticSite(
  inputs: DiagnosticInputs,
  source: { readonly path?: string; readonly start?: number; readonly end?: number } | null,
): DiagnosticSite {
  if (source?.path == null) return { label: '(source unavailable)' };
  const file = path.resolve(inputs.root, source.path);
  const { start, end } = source;
  if (start == null || end == null) return { id: file, label: file };
  return diagnosticSiteForText(file, inputs.host.readFile(file), start, end);
}

/** Use admitted UTF-16 offsets even when the parser's column convention differs from Vite's. */
export function diagnosticSiteForText(file: string, text: string | undefined, start?: number, end?: number) {
  if (text == null || start == null || end == null || start < 0 || end < start || end > text.length) {
    return { id: file, label: file };
  }
  const lines = text.slice(0, start).split(/\r\n|[\r\n]/u);
  const loc = { file, line: lines.length, column: lines[lines.length - 1]!.length };
  // Vite 8 also prints loc verbatim above the plugin message; don't point at two different columns.
  return { id: file, label: `${file}:${loc.line}:${loc.column}`, loc, start, end };
}

function handoffSite(inputs: DiagnosticInputs, resource: Resource, reason: Reason | undefined) {
  let source = reason?.frontierCause?.source;
  while (source != null && source.path == null) source = source.anchor;
  return diagnosticSite(inputs, source ?? resource.source);
}

/** Never infer source invalidity from an open analysis, an internal issue or an error message. */
export function frameworkRejection(reason: Reason): string | null {
  return reason.frontierCause?.frameworkErrorCode ?? reason.frontierCause?.issue?.frameworkErrorCode ?? null;
}

/** An admissible JIT alternative can still conflict with the requested build guarantees. */
function recoveryAdvice(request: SemanticAotBuildRequest): string {
  const conflicts: string[] = [];
  if (request.frameworkLinks?.policy === 'require-applied') {
    conflicts.push('Whole-application JIT cannot satisfy frameworkLinks policy "require-applied".');
  }
  if (request.resolveTemplateAssets != null && request.compilerTarget !== 'post-rc2-preview') {
    conflicts.push('The standard RC.2 JIT loader cannot process templateAssets. '
      + 'Before switching to JIT, bind imported URLs explicitly and verify that templateAssets is no longer needed.');
  }
  const retain = ' To retain AOT, rewrite the unsupported hook operation.';
  if (conflicts.length > 0) return retain + ' ' + conflicts.join(' ');
  const remove = request.compilationMode === 'hybrid' ? 'remove runtimeTemplates and ' : '';
  return retain + ` Otherwise, ${remove}set compilationMode: "compatible" to preserve the entire application as JIT, including its compiler and parser.`;
}

export function unavailableHandoffError(
  inputs: DiagnosticInputs, resources: readonly Resource[], recovery: SemanticAotBuildRequest | null,
): AotArtifactError {
  const failures = resources.map(resource => {
    const reason = resource.reasons.find(reason => frameworkRejection(reason) != null)
      ?? resource.reasons.find(reason => reason.frontierCause?.source != null)
      ?? resource.reasons[0];
    const site = handoffSite(inputs, resource, reason);
    const code = reason == null ? null : frameworkRejection(reason);
    const classification = code == null ? 'AOT cannot guarantee compilation of' : `${code}: Invalid template in`;
    const detail = reason == null ? resource.state : `${reason.summary} [${reason.stage}/${reason.reasonKind}]`;
    return { site, code, message: `${site.label}: ${classification} '${resource.resourceName}': ${detail}` };
  });
  const primary = failures.find(failure => failure.code != null) ?? failures[0]!;
  const advice = recovery == null ? '' : recoveryAdvice(recovery);
  return new AotArtifactError(
    primary.code == null ? 'AOT_ARTIFACT_UNSUPPORTED_VALUE' : 'AOT_ARTIFACT_INVALID_SOURCE',
    [primary, ...failures.filter(failure => failure !== primary)].map(failure => failure.message).join('\n') + advice,
    primary.site.id ?? inputs.root,
    primary.site,
  );
}

export function applicationFallbackAdvisory(inputs: DiagnosticInputs, resource: Resource): SemanticAotBuildAdvisory {
  const reason = resource.reasons[0];
  const site = handoffSite(inputs, resource, reason);
  return {
    code: 'AOT_APPLICATION_JIT_FALLBACK',
    message: `${site.label}: This application is preserved as JIT because a content hook used by '${resource.resourceName}' `
      + 'could not be compiled and its effects cannot be proven template-local. '
      + 'No AOT source or configuration patches are applied; the template compiler and expression parser remain required. '
      + (reason?.summary ?? ''),
    sourcePath: resource.source?.path == null ? null : path.resolve(inputs.root, resource.source.path),
    loc: site.loc,
  };
}

export function templateJitAdvisory(inputs: DiagnosticInputs, resource: Resource): SemanticAotBuildAdvisory {
  const site = diagnosticSite(inputs, resource.source);
  return {
    code: 'AOT_TEMPLATE_JIT_PRESERVED',
    message: `${site.label}: '${resource.resourceName}' is selected in runtimeTemplates and will compile at runtime. `
      + 'The application retains its template compiler, expression parser and authored registrations.',
    sourcePath: site.id ?? null,
    loc: site.loc,
  };
}

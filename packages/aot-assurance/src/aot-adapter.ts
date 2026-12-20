import { createHash } from 'node:crypto';
import { AOT_COMPILER_PATCH_RUNTIME_MODULE_ID, SemanticAotArtifactProvider, type SemanticAotBuildSession } from '@aurelia-ls/aot';
import { aureliaAot, type AotBuildReceipt } from '@aurelia-ls/aot-vite';
import type {
  AotAssuranceAdapter,
  AotBuildEvidence,
  AotAdapterRequest,
  EmissionFalsifier,
  RenderedModuleEvidence,
} from './contract.js';

/** Compose the real semantic provider and Vite preset for the private executable harness. */
export function createAotAssuranceAdapter(request: AotAdapterRequest): AotAssuranceAdapter {
  const semanticProvider = new SemanticAotArtifactProvider();
  const { falsifier } = request;
  let intervention: ReturnType<typeof falsifyEmission> | undefined;
  let receipt: AotBuildReceipt | null = null;
  const include = `${request.sourceRoot.replaceAll('\\', '/')}/**/*.{ts,js,html}`;
  return {
    plugins: aureliaAot({
      provider: falsifier == null ? semanticProvider : {
        async openBuild(input) {
          const session = await semanticProvider.openBuild(input);
          receipt = null;
          intervention = falsifyEmission(session, falsifier);
          return session;
        },
      },
      runtimeConfiguration: 'require-replaceable',
      compilationMode: request.compilationMode,
      conventions: {
        include,
        transformStandardDecorators: true,
      },
      receipt: {
        onReceipt(value) {
          receipt = value;
        },
      },
    }),
    readEvidence(moduleGraph: readonly RenderedModuleEvidence[]): Promise<AotBuildEvidence> {
      const semantic = semanticProvider.evidence();
      if (semantic == null || receipt == null) {
        throw new Error('AOT assurance adapter did not receive semantic and Vite build evidence.');
      }
      const artifacts = semantic.artifacts.map((artifact) => {
        const vite = receipt!.artifacts.find(candidate => candidate.compilerVariantKey === artifact.compilerVariantKey);
        const expected = intervention?.tagged.has(artifact.digest) ? tag(artifact.digest) : artifact.digest;
        if (!vite || vite.resourceKey !== artifact.resourceKey || vite.definitionName !== artifact.definitionName
          || vite.sourcePath !== artifact.carrierSourcePath.replaceAll('\\', '/')
          || vite.digest !== expected || artifact.payloadSpecifier != null && !vite.virtualId.endsWith(artifact.payloadSpecifier)) {
          throw new Error(`Vite receipt did not match semantic artifact '${artifact.sourcePath}'.`);
        }
        if (!moduleGraph.some(module => module.moduleId === vite.virtualId && module.renderedLength > 0)) {
          throw new Error(`No rendered production chunk contains the AOT payload for '${artifact.sourcePath}'.`);
        }
        return {
          generation: semantic.generation,
          sourceId: artifact.sourcePath,
          moduleId: vite.virtualId,
          definitionName: artifact.definitionName,
          needsCompile: artifact.needsCompile,
          sourceMap: { generatedFile: artifact.map.file, sources: artifact.map.sources },
        };
      });
      const changes = intervention?.changes.flatMap(({ specifier, digest, ...change }) => {
        const moduleId = change.role === 'application'
          ? receipt!.graph.find(module => module.id.endsWith(':' + specifier))?.id
          : artifacts[semantic.artifacts.findIndex(artifact =>
              artifact.digest === digest && (artifact.payloadSpecifier ?? null) === specifier)]?.moduleId;
        if (!moduleId || !moduleGraph.some(module => module.moduleId === moduleId && module.renderedLength > 0)) return [];
        return [{ ...change, moduleId }];
      });
      if (falsifier && !changes?.length) {
        throw new Error(`AOT emission falsifier '${falsifier}' did not mutate any emitted payload contributing to a production chunk.`);
      }
      return Promise.resolve({
        ...(falsifier && changes ? { intervention: { mode: falsifier, changes } } : {}),
        analysisCount: semantic.analysisCount,
        compilation: {
          mode: semantic.compilation.mode,
          fallbackScope: semantic.compilation.fallbackScope,
          preserved: semantic.compilation.preserved.map((resource) => ({
            resourceName: resource.resourceName,
            disposition: resource.disposition,
          })),
        },
        analysis: semantic.analysis,
        runtimeConfiguration: {
          mode: semantic.runtimeConfiguration.mode,
          occurrences: semantic.runtimeConfiguration.occurrences.map((occurrence) => ({
            carrierKind: occurrence.carrierKind,
            disposition: occurrence.disposition,
          })),
          modules: semantic.runtimeConfiguration.modules.map((module) => ({
            moduleSpecifier: module.moduleSpecifier,
            registrations: module.registrations,
          })),
        },
        artifacts,
      });
    },
  };
}

// Each openBuild creates a fresh session owned by this adapter. Shadow only emission
// on that instance: getters, private receivers, package authority and disposal stay intact.
function falsifyEmission(session: SemanticAotBuildSession, falsifier: EmissionFalsifier) {
  const artifactFor = session.artifactFor.bind(session);
  const transformSource = session.transformSource.bind(session);
  const virtualModuleFor = session.virtualModuleFor.bind(session);
  const tagged = new Set<string>();
  const changes: {
    role: 'definition' | 'patch' | 'application'; specifier: string | null;
    digest: string; beforeSha256: string; afterSha256: string;
  }[] = [];
  const payloads = new Set<string>();

  // A carrier and an HTML bridge can claim the same payload in either order. Both
  // claims must agree with the load, but a digest tag alone never proves a mutation.
  function claim<T extends { payloadSpecifier: string; payloadDigest: string }>(resource: T): T {
    if (falsifier === 'restore-needs-compile') return resource;
    payloads.add(resource.payloadSpecifier);
    tagged.add(resource.payloadDigest);
    return { ...resource, payloadDigest: tag(resource.payloadDigest) };
  }
  function mutate<T extends { code: string; digest: string }>(artifact: T, specifier: string | null): T {
    const application = specifier === AOT_COMPILER_PATCH_RUNTIME_MODULE_ID;
    // The carrier operation ignores patch.needsCompile and writes the actual
    // definition unconditionally. Only a standalone HTML definition uses the field.
    const code = application
      ? artifact.code.replace('definition.needsCompile = false;', 'definition.needsCompile = true;')
      : falsifyCode(artifact.code, falsifier);
    if (code !== artifact.code) {
      changes.push({
        specifier, digest: artifact.digest, role: application ? 'application' : specifier == null ? 'definition' : 'patch',
        beforeSha256: sha256(artifact.code), afterSha256: sha256(code),
      });
      tagged.add(artifact.digest);
    } else if (specifier == null) return artifact;
    return { ...artifact, code, digest: tag(artifact.digest) };
  }

  session.artifactFor = async request => {
    const artifact = await artifactFor(request);
    return artifact.payload == null ? mutate(artifact, null) : { ...artifact, payload: claim(artifact.payload) };
  };
  session.transformSource = async request => {
    const artifact = await transformSource(request);
    return artifact == null || !artifact.resources.length || falsifier === 'restore-needs-compile' ? artifact : {
      ...artifact,
      digest: tag(artifact.digest),
      resources: artifact.resources.map(claim),
    };
  };
  session.virtualModuleFor = async request => {
    const artifact = await virtualModuleFor(request);
    const application = falsifier === 'restore-needs-compile' && request.specifier === AOT_COMPILER_PATCH_RUNTIME_MODULE_ID;
    return artifact != null && (application || payloads.has(request.specifier)) ? mutate(artifact, request.specifier) : artifact;
  };
  return { changes, tagged };
}

const tag = (digest: string) => digest.trim() ? `${digest}:falsified` : digest;
const sha256 = (code: string) => createHash('sha256').update(code).digest('hex');

function falsifyCode(code: string, falsifier: EmissionFalsifier): string {
  switch (falsifier) {
    case 'restore-needs-compile':
      return code.replace(/(?:needsCompile|"needsCompile"): false/u, '"needsCompile": true');
    case 'mutate-instruction':
      return code.replace(
        /"type": (?:0|1|2|3|10|11|12|13|14|15|16|30|31|32|33|34|35|36|50|52|200)\b/u,
        '"type": 9999',
      );
    case 'drop-nested-definition':
      return code.replace(
        /^Object\.assign\(\$definition(?!0\b)\d+,[\s\S]*?(?=^Object\.assign\(\$definition\d+,)/mu,
        '',
      );
  }
}

import { SemanticAotArtifactProvider, type SemanticAotBuildSession } from '@aurelia-ls/aot';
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
  let changed: ReadonlySet<string> | undefined;
  let receipt: AotBuildReceipt | null = null;
  const include = `${request.sourceRoot.replaceAll('\\', '/')}/**/*.{ts,js,html}`;
  return {
    plugins: aureliaAot({
      provider: falsifier == null ? semanticProvider : {
        async openBuild(input) {
          const session = await semanticProvider.openBuild(input);
          receipt = null;
          changed = falsifyEmission(session, falsifier);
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
      if (falsifier != null && !semantic.artifacts.some(artifact => changed?.has(artifact.digest))) {
        throw new Error(`AOT emission falsifier '${falsifier}' did not mutate any emitted payload.`);
      }
      return Promise.resolve({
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
        artifacts: semantic.artifacts.map((artifact) => {
          const vite = receipt!.artifacts.find((candidate) =>
            candidate.compilerVariantKey === artifact.compilerVariantKey
          );
          if (vite == null) {
            throw new Error(`Vite receipt omitted semantic artifact '${artifact.sourcePath}'.`);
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
            sourceMap: {
              generatedFile: artifact.map.file,
              sources: artifact.map.sources,
            },
          };
        }),
      });
    },
  };
}

// Each openBuild creates a fresh session owned by this adapter. Shadow only emission
// on that instance: getters, private receivers, package authority and disposal stay intact.
function falsifyEmission(session: SemanticAotBuildSession, falsifier: EmissionFalsifier): ReadonlySet<string> {
  const artifactFor = session.artifactFor.bind(session);
  const transformSource = session.transformSource.bind(session);
  const virtualModuleFor = session.virtualModuleFor.bind(session);
  const changed = new Set<string>();
  const payloads = new Set<string>();
  const tag = (digest: string) => digest.trim() ? `${digest}:falsified` : digest;

  // A carrier and an HTML bridge can claim the same payload in either order. Both
  // claims must agree with the load, but a digest tag alone never proves a mutation.
  function claim<T extends { payloadSpecifier: string; payloadDigest: string }>(resource: T): T {
    payloads.add(resource.payloadSpecifier);
    return { ...resource, payloadDigest: tag(resource.payloadDigest) };
  }
  function mutate<T extends { code: string; digest: string }>(artifact: T, claimed: boolean): T {
    const code = falsifyCode(artifact.code, falsifier);
    if (code !== artifact.code) changed.add(artifact.digest);
    else if (!claimed) return artifact;
    return { ...artifact, code, digest: tag(artifact.digest) };
  }

  session.artifactFor = async request => {
    const artifact = await artifactFor(request);
    return artifact.payload == null ? mutate(artifact, false) : { ...artifact, payload: claim(artifact.payload) };
  };
  session.transformSource = async request => {
    const artifact = await transformSource(request);
    return artifact == null || !artifact.resources.length ? artifact : {
      ...artifact,
      digest: tag(artifact.digest),
      resources: artifact.resources.map(claim),
    };
  };
  session.virtualModuleFor = async request => {
    const artifact = await virtualModuleFor(request);
    return artifact != null && payloads.has(request.specifier) ? mutate(artifact, true) : artifact;
  };
  return changed;
}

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

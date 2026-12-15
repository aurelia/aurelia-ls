import { AotViteError } from "./aot-vite-error.js";
import type { AotBuildSession, AotResourceImportPlan } from "./contracts.js";
import { sourcePathKey } from "./framework-links.js";

/** The checker and Vite need not select the same JS, even with identical declarations.
 * Verify at the consuming module, then check the actual graph after other plugins ran. */
export class ResourceImports {
  readonly #expected = new Map<string, { readonly plan: AotResourceImportPlan; readonly templateCode?: string }>();
  readonly #validated = new Map<string, string>();

  public recordValidatedSource(id: string): void {
    this.#validated.set(id, sourcePathKey(id));
  }

  public async verify(
    session: AotBuildSession,
    sourcePath: string,
    id: string,
    development: boolean,
    resolve: (specifier: string) => Promise<{ id: string; external?: unknown } | null>,
    templateCode?: string,
  ): Promise<void> {
    const plan = session.packageImportsFor?.({ sourcePath });
    if (!plan) return;
    for (const edge of plan.imports) {
      if (!edge.specifier) {
        throw new AotViteError("AOT_VITE_SOURCE_AUTHORITY",
          `Cannot verify an indirect resource import from '${sourcePath}' to '${edge.sourcePath}'. Use a direct package entry or JIT.`,
          sourcePath);
      }
      const target = await resolve(edge.specifier);
      const key = target && sourcePathKey(target.id);
      if (!key || target.external || key !== sourcePathKey(edge.sourcePath)) {
        throw new AotViteError("AOT_VITE_SOURCE_AUTHORITY",
          `Cannot verify resource '${edge.specifier}' from '${sourcePath}'. Expected the admitted source '${edge.sourcePath}'`
          + `, received '${target?.id ?? "unresolved"}'. Check package exports, aliases and externalization.`, sourcePath);
      }
      if (!session.ownsSource?.({ sourcePath: edge.sourcePath })
        || (development && key.includes("/node_modules/"))) {
        throw new AotViteError("AOT_VITE_SOURCE_AUTHORITY",
          `Cannot validate the source of '${edge.specifier}' in this build. Use a directly admitted, unoptimized resource or JIT.`,
          sourcePath);
      }
    }
    this.#expected.set(id, { plan, ...(templateCode == null ? {} : { templateCode }) });
  }

  public assertGraph(
    read: (id: string) => { code: string | null; importedIds: readonly string[] } | null,
  ): (id: string) => string | undefined {
    const sources = new Map<string, string>();
    for (const [id, { plan, templateCode }] of this.#expected) {
      const info = read(id);
      if (info?.code == null || !(templateCode == null ? plan.matchesScriptBindings(info.code) : templateCode === info.code)) {
        throw new AotViteError("AOT_VITE_SOURCE_AUTHORITY",
          `The emitted binding of a package resource changed in '${id}'.`, id);
      }
      // Validation belongs to a Vite module, not every spelling of its file.
      // Only after that join can we compare against the compiler's physical source.
      const imports = new Set(info.importedIds.map(imported => this.#validated.get(imported)));
      for (const edge of plan.imports) {
        const key = sourcePathKey(edge.sourcePath);
        if (!imports.has(key)) {
          throw new AotViteError("AOT_VITE_SOURCE_AUTHORITY",
            `The emitted import of '${edge.specifier ?? edge.sourcePath}' from '${id}' did not reach its verified resource source '${edge.sourcePath}'.`,
            id);
        }
        sources.set(key, edge.sourcePath);
      }
    }
    return id => {
      const key = this.#validated.get(id);
      return key && sources.get(key);
    };
  }
}

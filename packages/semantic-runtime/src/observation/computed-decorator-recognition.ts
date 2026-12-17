import ts from 'typescript';

import type { ProjectBootFrame } from '../boot/frames.js';
import type { SemanticFrameworkSelection } from '../framework/versions.js';
import { legacyObservationApi, untrustedObservationImport } from './rc-observation-authority.js';
import type { AddressHandle } from '../kernel/handles.js';
import {
  readImportedExportName,
  readSourceImportBindings,
} from '../evaluation/import-bindings.js';
import {
  unwrapExpression,
} from '../evaluation/ts-syntax.js';
import type { TypeSystemProject } from '../type-system/project.js';
import {
  decoratedTargetName,
  sourceDecoratorTargetKind,
  type SourceDecoratorTargetKind,
} from '../type-system/decorator-target.js';

const AURELIA_COMPUTED_DECORATOR_MODULES = new Set([
  'aurelia',
  '@aurelia/runtime',
]);

const AURELIA_COMPUTED_DECORATOR_EXPORTS = new Set([
  'computed',
]);

/** Source site for an @computed(...) decorator form that runtime computed-decorators.ts rejects with AUR0228. */
export class ComputedDecoratorSite {
  readonly kind = 'computed-decorator-site' as const;

  constructor(
    readonly sourcePath: string,
    readonly sourceFileAddressHandle: AddressHandle,
    readonly start: number,
    readonly end: number,
    readonly decoratorName: string,
    readonly targetKind: SourceDecoratorTargetKind,
    readonly targetName: string | null,
    readonly getterOnly = false,
  ) {}
}

/** Only called decorators use the getter-only release's AUR0228 path.
 * A bare decorator on a method was not supported either, but fails differently. */
export function readInvalidComputedDecoratorSites(
  project: ProjectBootFrame,
  typeSystem: TypeSystemProject,
  framework?: SemanticFrameworkSelection,
): readonly ComputedDecoratorSite[] {
  return project.sourceFiles.flatMap((source) => {
    const sourceFile = typeSystem.readProgramSourceFileByProjectPath(source.path);
    if (sourceFile == null || sourceFile.isDeclarationFile) return [];
    return readSourceFileInvalidComputedDecoratorSites(
      source.path, source.addressHandle, sourceFile, typeSystem.forSourceFile(sourceFile.fileName).checker,
      framework, !project.compilerOptions.optionsForFile(sourceFile.fileName).experimentalDecorators,
    );
  });
}

function readSourceFileInvalidComputedDecoratorSites(
  sourcePath: string,
  sourceFileAddressHandle: AddressHandle,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  framework: SemanticFrameworkSelection | undefined,
  standardDecorators: boolean,
): readonly ComputedDecoratorSite[] {
  const getterOnly = standardDecorators && framework?.rules.find(rule => rule.id === 'computed-method')?.state === 'disabled';
  const bindings = readSourceImportBindings(
    sourceFile,
    AURELIA_COMPUTED_DECORATOR_MODULES,
    AURELIA_COMPUTED_DECORATOR_EXPORTS,
    checker,
  );
  const sites: ComputedDecoratorSite[] = [];
  const visit = (node: ts.Node): void => {
    const targetKind = sourceDecoratorTargetKind(node);
    if (targetKind != null && targetKind !== 'getter' && ts.canHaveDecorators(node)
      && (targetKind !== 'method' || (getterOnly && ts.isMethodDeclaration(node) && node.body != null))) {
      for (const decorator of ts.getDecorators(node) ?? []) {
        const call = unwrapExpression(decorator.expression);
        if (!ts.isCallExpression(call) || readImportedExportName(call.expression, bindings, true) !== 'computed') continue;
        if (untrustedObservationImport(call.expression, checker, framework)) continue;
        const verifiedGetterOnly = getterOnly && legacyObservationApi(call.expression, checker, framework, 'computed-method');
        if (targetKind === 'method' && !verifiedGetterOnly) continue;
        sites.push(new ComputedDecoratorSite(
          sourcePath,
          sourceFileAddressHandle,
          decorator.getStart(sourceFile),
          decorator.end,
          'computed',
          targetKind,
          decoratedTargetName(node),
          verifiedGetterOnly,
        ));
      }
    }

    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return sites;
}

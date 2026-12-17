import path from 'node:path';
import ts from 'typescript';

import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import type { SemanticFrameworkObservation, SemanticFrameworkSelection } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { checkerValueImportName, symbolForExpression } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { DiContainerApiMethodKind, readDiContainerApiCallSites } from './container-api-recognition.js';
import { DiIssueKind, DiIssueSubjectKind, type DiIssue } from './di-issue.js';
import { DiClassDecoratorMode, diClassDecoratorModeForTypeSystem, readClassInjectionMetadata } from './injection-metadata.js';

const modules = new Set(['aurelia', '@aurelia/kernel']);

/** Only the ordered activation model can establish a failing interface lookup.
 * A createInterface expression alone says nothing about a later registration. */
export function collectDiObservations(
  store: KernelStoreReadView,
  typeSystem: TypeSystemProject,
  framework: SemanticFrameworkSelection,
  issues: readonly DiIssue[],
): SemanticFrameworkObservation[] {
  const { project } = typeSystem;
  const rows: SemanticFrameworkObservation[] = [];
  for (const issue of issues) {
    const fresh = issue.subject.kind === DiIssueSubjectKind.ContainerApiCall && issue.subject.missingFreshProvider;
    if (!fresh && issue.issueKind !== DiIssueKind.NoJitInterface) continue;
    const source = authoredSourceAddressForAnchorHandle(store, issue.sourceAddressHandle);
    if (!source?.sourceFile || !source.sourceSpan) continue;
    const { start, end } = source.sourceSpan;
    const code = issue.frameworkErrorCode;
    const orderDependent = fresh && framework.rules.find(r => r.id === 'di-interface-error')?.state === 'disabled';
    rows.push({
      filePath: sourceFileAddressHostPath(project.workspaceRootDir, source.sourceFile), start, end,
      rule: 'di-interface-error', state: code != null || orderDependent ? 'known' : 'unknown',
      value: code ?? (orderDependent ? 'order-dependent' : 'unknown'),
      message: orderDependent ? 'A fresh lookup can throw TypeError before AUR0017, depending on prior default-provider activation.'
        : code == null ? 'The interface lookup fails, but the kernel error code is unresolved.'
        : fresh ? 'AUR0017: fresh activation fails consistently without a provider.'
        : code + ': the container cannot auto-register this interface.',
    });
  }

  // This is a cache-ownership observation, not an assertion that the app
  // queried the base first or that the two classes request unequal keys.
  const rule = framework.rules.find(r => r.id === 'di-class-local');
  if (rule == null) return rows;
  const reads = new Set<ts.ClassDeclaration>();
  const candidates: { derived: ts.ClassDeclaration; annotated: boolean; open: boolean }[] = [];
  const recordRead = (checker: ts.TypeChecker, expression: ts.Expression) => {
    const target = symbolForExpression(checker, unwrapExpression(expression))?.valueDeclaration;
    if (target != null && ts.isClassDeclaration(target)) reads.add(target);
  };
  for (const source of project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource) continue;
    const owner = typeSystem.forSourceFile(path.resolve(project.rootDir, source.path));
    const file = owner.readProgramSourceFileByProjectPath(source.path);
    if (!file || file.isDeclarationFile) continue;
    const checker = owner.checker;
    function inspect(node: ts.Node): void {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'getDependencies' && node.arguments.length === 1
        && checkerValueImportName(node.expression.expression, checker, modules) === 'DI') {
        recordRead(checker, node.arguments[0]!);
      }
      if (ts.isClassDeclaration(node) && node.name) {
        const parent = node.heritageClauses?.find(c => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
        const base = parent && symbolForExpression(checker, parent.expression)?.valueDeclaration;
        if (base && ts.isClassDeclaration(base) && !base.getSourceFile().isDeclarationFile) {
          const annotated = readClassInjectionMetadata(node, owner).ownsAnnotationMetadata
            && readClassInjectionMetadata(base, owner).ownsAnnotationMetadata;
          if (annotated || (ownStaticInject(node) && ownStaticInject(base))) {
            candidates.push({ derived: node, annotated,
              open: annotated && diClassDecoratorModeForTypeSystem(owner) !== DiClassDecoratorMode.Standard });
          }
        }
      }
      ts.forEachChild(node, inspect);
    }
    if (file.text.includes('extends') || file.text.includes('getDependencies')) inspect(file);
  }
  // An unrelated static property called inject is not Aurelia authority.
  if (candidates.some(({ derived, annotated }) => !annotated && !reads.has(derived))) {
    for (const site of readDiContainerApiCallSites(project, typeSystem)) {
      if (site.keyExpression && (site.methodKind === DiContainerApiMethodKind.Get
        || site.methodKind === DiContainerApiMethodKind.Invoke || site.methodKind === DiContainerApiMethodKind.GetFactory)) {
        const owner = typeSystem.forSourceFile(site.sourceNode.getSourceFile().fileName);
        recordRead(owner.checker, site.keyExpression);
      }
    }
  }
  for (const { derived, annotated, open } of candidates) {
    if (!annotated && !reads.has(derived)) continue;
    const name = derived.name!;
    const known = !open && rule.state !== 'unknown';
    const local = rule.state === 'enabled';
    rows.push({
      rule: rule.id, filePath: path.resolve(project.rootDir, name.getSourceFile().fileName),
      start: name.getStart(), end: name.end, state: known ? 'known' : 'unknown',
      value: !known ? 'unknown' : local ? 'class-local' : 'inherited',
      message: open ? 'Check the emitted injection metadata in the configured decorator mode.'
        : !known ? rule.explanation
        : local ? 'Each constructor owns its dependency cache and writes to its own injection metadata.'
        : annotated ? 'The subclass can write to inherited injection metadata. The observed dependencies depend on lookup order.'
        : 'Reading base dependencies first can make the subclass reuse the base cache despite its own static inject.',
    });
  }
  return rows;
}

function ownStaticInject(declaration: ts.ClassDeclaration): boolean {
  return declaration.members.some(member => ts.isPropertyDeclaration(member)
    && member.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword)
    && ts.isIdentifier(member.name) && member.name.text === 'inject'
    && member.initializer != null && ts.isArrayLiteralExpression(unwrapExpression(member.initializer)));
}

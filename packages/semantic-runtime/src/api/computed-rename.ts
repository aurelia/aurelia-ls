import ts from 'typescript';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { hasStaticModifier, unwrapExpression } from '../evaluation/ts-syntax.js';
import { ExpressionParser } from '../expression/expression-parser.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { ComputedObservationDependencyMode } from '../observation/computed-observation.js';
import { computedGetterObservation } from '../observation/computed-observation-recognition.js';
import { notificationDecorator } from '../observation/notification-decorator.js';
import { untrustedObservationImport } from '../observation/rc-observation-authority.js';
import { readTrackableMethodDependency } from '../observation/trackable-method-dependency-recognition.js';
import type { TypeSystemRelatedMemberFamily } from '../type-system/related-member-symbols.js';
import { memberDependencyOwner, visitDependencyExpression, visitDependencySelector, type DependencyOccurrence } from './dependency-occurrence.js';
import { sourceReferenceForProjectTsNode, sourceReferenceForProjectTypeScriptSpan, type SemanticSourceReference } from './source-reference.js';

type Owner = ts.ClassLikeDeclarationBase;

/** An inherited getter can run on multiple concrete receivers. Editing one
 * dependency literal must preserve its meaning on every one of them. */
function computedOwners(emission: AureliaAppWorldProjectEmission) {
  const owners = new Map<Owner, Set<Owner>>();
  function visit(node: ts.Node) {
    if (ts.isClassLike(node)) {
      for (const base of emission.typeSystem.readClassPrototypeChain(node)) {
        const receivers = owners.get(base);
        if (receivers) receivers.add(node);
        else owners.set(base, new Set([node]));
      }
    }
    ts.forEachChild(node, visit);
  }
  for (const file of emission.typeSystem.readProjectEditableProgramSourceFiles()) {
    if (!file.isDeclarationFile) visit(file);
  }
  return owners;
}

export function computedRename(
  emission: AureliaAppWorldProjectEmission, target: SemanticSourceReference,
  family: TypeSystemRelatedMemberFamily | null | undefined, oldName: string, newName: string | null,
): readonly DependencyOccurrence[] {
  const owns = memberDependencyOwner(emission, target, family, oldName);
  const rows: DependencyOccurrence[] = [];
  const { project, typeSystem } = emission;
  const framework = emission.preTemplate.framework;
  for (const [owner, receivers] of computedOwners(emission)) {
    const file = owner.getSourceFile();
    const program = typeSystem.forSourceFile(file.fileName);
    const checker = program.checker;
    const matches = (type: ts.Type) => owns(type, checker);
    for (const member of owner.members) {
      if ((!ts.isGetAccessorDeclaration(member) && !ts.isMethodDeclaration(member)) || hasStaticModifier(member)) continue;
      const decorators = ts.getDecorators(member);
      if (!decorators?.length) continue;
      for (const decorator of decorators) {
        const expression = unwrapExpression(decorator.expression);
        const call = ts.isCallExpression(expression) ? expression : null;
        if (!call?.arguments.length) continue;
        const kind = notificationDecorator(program, call.expression);
        if (kind !== 'computed' && kind !== 'astTrack' && kind !== 'wrapped-computed' && kind !== 'wrapped-astTrack') continue;
        const method = ts.isMethodDeclaration(member);
        const config = { call, decoratorName: 'computed', directDecorator: false };
        const dependency = method && readTrackableMethodDependency(member, checker)
          || computedGetterObservation(config, checker, framework).dependency;
        const open = decorators.length > 1 || kind.startsWith('wrapped-') || untrustedObservationImport(call.expression, checker, framework)
          || project.compilerOptions.optionsForFile(file.fileName).experimentalDecorators === true;
        const evidence = new Map<number, DependencyOccurrence[]>();
        for (const instance of receivers) {
          const receiver = checker.getTypeAtLocation(instance);
          const root = matches(receiver);
          const involved = root === 'selected' || root === 'ambiguous';
          const argument = call.arguments[0]!;
          const fallback = sourceReferenceForProjectTsNode(project, argument);
          const uncertain = (reason: string, source = fallback) =>
            rows.push({ state: 'uncertain', kind: 'computed', source, reason });
          if (dependency === 'unverified-provider' || dependency.dependencyMode === ComputedObservationDependencyMode.Open) {
            if (involved) uncertain('Check the computed options and name each dependency explicitly before retrying.');
            continue;
          }
          for (const { key, start, end } of dependency.dependencyKeyReads) {
            if (start == null || end == null) {
              if (involved) uncertain('Check the computed dependency source before retrying.');
              continue;
            }
            const raw = file.text.slice(start, end);
            const literal = sourceReferenceForProjectTypeScriptSpan(project, file.fileName, start, end);
            visitDependencyExpression(checker, receiver, member, key, matches, (match, property, from, to, unsafe) => {
              if (property !== oldName && property !== newName) {
                rows.push({ kind: 'computed', state: 'receiver', source: literal });
                return;
              }
              if (raw.slice(1, -1) !== key || key.slice(from, to) !== property) {
                uncertain('Use an unescaped property spelling in the dependency before retrying.', literal);
                return;
              }
              const source = sourceReferenceForProjectTypeScriptSpan(project, file.fileName, start + 1 + from, start + 1 + to);
              if (open || unsafe || match !== 'selected') {
                uncertain(unsafe ?? 'Verify the computed decorator and the property selected on every receiver.', source);
                return;
              }
              if (property !== oldName) {
                rows.push({ state: 'capture', kind: 'computed', source });
                return;
              }
              if (newName != null) {
                const parsed = new ExpressionParser().parse(newName, 'IsProperty');
                if (parsed.kind !== ExpressionParseResultKind.ExpressionSuccess || parsed.ast.$kind !== 'AccessScope'
                  || parsed.ast.name.name !== newName) {
                  uncertain('Choose a name that will still read a property in the dependency expression.', source);
                  return;
                }
              }
              const sites = evidence.get(source.start!) ?? [];
              sites.push({ state: 'exact', kind: 'computed', source });
              evidence.set(source.start!, sites);
            }, message => uncertain(message, literal));
          }
          for (const fn of dependency.dependencyFunctions) {
            visitDependencySelector(checker, fn, matches, involved, family, oldName, newName,
              node => uncertain('Give the computed selector an explicit receiver type and a direct property read.',
                sourceReferenceForProjectTsNode(project, node)),
              node => rows.push({ state: 'receiver', kind: 'computed', source: sourceReferenceForProjectTsNode(project, node) }));
          }
        }
        for (const sites of evidence.values()) {
          const first = sites[0]!;
          rows.push(sites.length === receivers.size ? first : {
            ...first, state: 'uncertain', reason: 'One inherited dependency can read different members on different receivers.',
          });
        }
        // Standard decorators apply in reverse order. Only the outer
        // computed metadata determines the final explicit dependency list.
        break;
      }
    }
  }
  return rows;
}

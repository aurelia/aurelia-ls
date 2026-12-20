import path from 'node:path';
import ts from 'typescript';
import { staticClassMemberName } from '../evaluation/class-values.js';
import { hasStaticModifier, readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import { evaluationPropertyKeyString } from '../evaluation/operators.js';
import { evaluationValuesShareLineage } from '../evaluation/value-relation.js';
import type { EvaluatedProjectSource, StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import { evaluationModuleKey } from '../evaluation/package-origin.js';
import { EvaluationValueKind, isEvaluationPrimitiveValue, type EvaluationValue } from '../evaluation/values.js';
import { OpenSeamReasonKind } from '../kernel/open-seam.js';
import type { ResourceDefinitionSourceAttachment } from '../resources/resource-definition-source-attachment.js';
import type { ResourceRecognitionProjectResult } from '../resources/resource-recognition-project-pass.js';
import { ResourceCarrierKind } from '../resources/resource-kind.js';
import { staticDefinitionFields, staticDefinitionWrites } from './static-definition-writes.js';

const inheritedBindables = new Set(['bindables']);

export interface CompilerResourceImport {
  readonly importer: string;
  readonly specifier: string | null;
  readonly sourcePath: string;
  readonly localName?: string;
}

/**
 * Follow the operands of selected headers, not all imports of their files.
 * The evaluator owns the resolution (including JS backing a package declaration).
 * A declaration from a checker, or a fresh resolution against disk, cannot stand
 * in for the binding used to make this compiler decision.
 */
export function compilerResourceOperands(
  evaluation: StaticProjectEvaluationResult,
  resources: ResourceRecognitionProjectResult,
  paths: Set<string>,
  requireImport: (edge: CompilerResourceImport) => void,
) {
  const key = (file: string) => evaluationModuleKey(evaluation.project.rootDir, file);
  const evaluated = evaluation.readEvaluatedSources();
  const writes = staticDefinitionWrites();
  const sources = new Map(evaluated.flatMap(source =>
    [source.moduleKey, source.sourceFile.fileName].map(file => [key(file), source] as const)));
  const observations = new Map(resources.sources.flatMap(source => source.emission.definitions.map(header =>
    [header.productHandle, source.observations[header.observationIndex]] as const)));
  const seen = new Set<ts.Node>();
  const values = new Set<EvaluationValue>();
  const selected = new Set<ts.Node>();
  let open: string | undefined;

  function visitValue(value: EvaluationValue): void {
    if (values.has(value)) return;
    values.add(value);
    if (value.kind === EvaluationValueKind.Array) {
      const pressure = [...value.aggregateOpenSeams, ...value.elements.flatMap(element => element.openSeams)]
        .find(seam => seam.reasonKinds.includes(OpenSeamReasonKind.StaticEvaluationDynamicMutation));
      if (pressure && !open) {
        open = `A possible array write in '${pressure.node?.getSourceFile().fileName}' leaves resource metadata open. Use a static list or JIT.`;
      }
      for (const element of value.elements) {
        if (element.expression) visit(element.expression);
        visitValue(element.value);
      }
    } else if (value.kind === EvaluationValueKind.Object) {
      for (const property of value.properties.values()) {
        if (property.node) visit(property.node);
        visitValue(property.value);
      }
    }
  }

  // Immutable exports can be retained as values without a live binding
  // cell. In particular a barrel's export specifier is NOT evidence that
  // its source owns the value used to lower this template. Even a single
  // imported string can select a different bindable inside a local list.
  function checkProducer(target: EvaluatedProjectSource, name: string, value: EvaluationValue): void {
    if (!isEvaluationPrimitiveValue(value) && value.kind !== EvaluationValueKind.Array
      && value.kind !== EvaluationValueKind.Object && value.kind !== EvaluationValueKind.Class) return;
    const producer = value.node?.getSourceFile();
    if (!producer || producer.isDeclarationFile || key(producer.fileName) === key(target.sourceFile.fileName)) return;
    // A real local export can stage a direct import. Retain the actual
    // initializer and its binding contract rather than inventing a re-export.
    const local = target.evaluation.environment.readBinding(name);
    const declaration = local?.declaration;
    if (local && declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
      && (local.value === value || evaluationValuesShareLineage(local.value, value))) {
      const rhs = unwrapExpression(declaration.initializer);
      if (ts.isIdentifier(rhs) && target.linkedImports.some(link => link.localName === rhs.text)) {
        visit(rhs);
        return;
      }
    }
    open ??= `Cannot verify forwarded resource binding '${name}' from '${target.sourceFile.fileName}' to '${producer.fileName}'. Import the producer directly or use JIT.`;
  }

  function visit(node: ts.Node): void {
    if (seen.has(node) || ts.isTypeNode(node) || ts.isClassLike(node) || ts.isFunctionLike(node)) return;
    seen.add(node);
    if (ts.isIdentifier(node)) {
      if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
        || ts.isPropertyAssignment(node.parent) && node.parent.name === node) return;
      const source = sources.get(key(node.getSourceFile().fileName));
      const binding = source?.evaluation.environment.readBinding(node.text);
      if (!source || !binding) return;
      // Only inspect the selected namespace member. A different,
      // unconsumed export of the same namespace need not be local.
      if (binding.value.kind === EvaluationValueKind.ModuleNamespace) {
        const target = sources.get(key(binding.value.moduleKey));
        const access = node.parent;
        if (target && (ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access))
          && access.expression === node) {
          const argument = ts.isElementAccessExpression(access) ? unwrapExpression(access.argumentExpression) : undefined;
          const selector = argument && ts.isIdentifier(argument) ? source.evaluation.environment.readBinding(argument.text) : null;
          const name = ts.isPropertyAccessExpression(access) ? access.name.text
            : argument && ts.isStringLiteralLike(argument) ? argument.text
            : selector && !selector.mutable && !selector.openSeams.length ? evaluationPropertyKeyString(selector.value) : null;
          const entry = name && binding.value.exportEntries.get(name);
          if (entry) {
            checkProducer(target, entry.name, entry.value);
            visitValue(entry.value);
          }
        }
      }
      const edge = source.linkedImports.find(link => link.localName === node.text);
      if (edge) {
        const target = sources.get(key(edge.targetModuleKey));
        // HTML and style imports have loader-owned roles (and rewritten ids).
        if (!target || target.sourceFile.isDeclarationFile || !/\.[cm]?[jt]sx?$/iu.test(target.sourceFile.fileName)) return;
        const importer = path.resolve(source.sourceFile.fileName);
        const sourcePath = path.resolve(target.sourceFile.fileName);
        paths.add(importer);
        paths.add(sourcePath);
        requireImport({ importer, specifier: edge.moduleSpecifier, sourcePath, localName: edge.localName });
        if (source.sourceFile.statements.some(statement => ts.isImportDeclaration(statement)
          && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === edge.moduleSpecifier)) {
          writes.imported(source.sourceFile, target.sourceFile);
        }
        const imported = binding.declaration;
        const name = imported && ts.isImportSpecifier(imported) ? (imported.propertyName ?? imported.name).text : node.text;
        checkProducer(target, name, binding.value);
        const producer = binding.importTarget?.declaration?.getSourceFile();
        if (producer && !producer.isDeclarationFile && key(producer.fileName) !== key(sourcePath)) {
          open ??= `Cannot verify forwarded resource binding '${node.text}' from '${sourcePath}' to '${producer.fileName}'. Import the producer directly or use JIT.`;
        }
      }
      const declaration = (binding.importTarget ?? binding).declaration;
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) visit(declaration.initializer);
      const element = declaration && (ts.isBindingElement(declaration) ? declaration
        : declaration.parent && ts.isBindingElement(declaration.parent) ? declaration.parent : undefined);
      if (element && ts.isVariableDeclaration(element.parent.parent) && element.parent.parent.initializer) {
        const initializer = unwrapExpression(element.parent.parent.initializer);
        visit(initializer);
        const namespace = ts.isIdentifier(initializer) && source.evaluation.environment.readValue(initializer.text);
        if (namespace && namespace.kind === EvaluationValueKind.ModuleNamespace) {
          const target = sources.get(key(namespace.moduleKey));
          if (target) {
            const name = element.propertyName && readPropertyName(element.propertyName);
            checkProducer(target, name ?? node.text, binding.value);
          }
        }
      }
      visitValue(binding.value);
      return;
    }
    ts.forEachChild(node, visit);
  }

  return {
    definition(attachment: ResourceDefinitionSourceAttachment) {
      const observation = observations.get(attachment.headerProductHandle);
      if (observation?.definitionNode) visit(observation.definitionNode);
      const target = observation?.definition?.target?.declarationNode;
      if (!target || !ts.isClassLike(target)) return;
      selected.add(target);
      const fields = staticDefinitionFields(observation?.definition?.type);
      const environment = sources.get(key(target.getSourceFile().fileName))?.evaluation.environment;
      if (observation?.carrierKind === ResourceCarrierKind.StaticAu && target.name) {
        const value = environment?.readValue(target.name.text);
        writes.add(value ?? null, target, fields);
        // Bindable convergence reads the nearest Type.bindables in the
        // constructor chain. Do not apply this to own-only class defaults
        // (e.g. shadowOptions), or walk past a shadowing class field.
        if (fields.has('bindables') && value?.kind === EvaluationValueKind.Class) {
          let current = value;
          while (!current.properties.has('bindables') && current.baseClass) {
            const base = current.baseClass;
            const heritage = current.declaration.heritageClauses?.find(clause => clause.token === ts.SyntaxKind.ExtendsKeyword);
            if (heritage) visit(heritage);
            current = base;
            writes.add(current, target, inheritedBindables);
            const member = current.properties.get('bindables')?.node;
            if (member && ts.isPropertyDeclaration(member) && member.initializer) {
              paths.add(path.resolve(member.getSourceFile().fileName));
              if (ts.isComputedPropertyName(member.name)) visit(member.name.expression);
              visit(member.initializer);
            }
          }
        }
      }
      for (const member of target.members) {
        if (ts.isPropertyDeclaration(member) && member.initializer && hasStaticModifier(member)) {
          const field = staticClassMemberName(member, environment);
          if (field != null && fields.has(field)) {
            if (ts.isComputedPropertyName(member.name)) visit(member.name.expression);
            visit(member.initializer);
          }
        }
        if (ts.canHaveDecorators(member)) {
          for (const decorator of ts.getDecorators(member) ?? []) {
            if (ts.isCallExpression(decorator.expression)) decorator.expression.arguments.forEach(visit);
          }
        }
      }
    },
    registration(node: ts.Node, value: EvaluationValue) {
      if (value.kind === EvaluationValueKind.ModuleNamespace
        || (value.kind === EvaluationValueKind.Class && selected.has(value.declaration))) visit(node);
    },
    get open() { return open ?? writes.refusal(evaluated); },
  };
}

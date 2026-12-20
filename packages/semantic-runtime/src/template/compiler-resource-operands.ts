import path from 'node:path';
import ts from 'typescript';
import { staticClassMemberName } from '../evaluation/class-values.js';
import { hasStaticModifier } from '../evaluation/ts-syntax.js';
import type { StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import { evaluationModuleKey } from '../evaluation/package-origin.js';
import { EvaluationValueKind, type EvaluationValue } from '../evaluation/values.js';
import { OpenSeamReasonKind } from '../kernel/open-seam.js';
import type { ResourceDefinitionSourceAttachment } from '../resources/resource-definition-source-attachment.js';
import type { ResourceRecognitionProjectResult } from '../resources/resource-recognition-project-pass.js';
import { ResourceCarrierKind } from '../resources/resource-kind.js';
import { staticDefinitionFields, staticDefinitionWrites } from './static-definition-writes.js';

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

  function visit(node: ts.Node): void {
    if (seen.has(node) || ts.isTypeNode(node) || ts.isClassLike(node) || ts.isFunctionLike(node)) return;
    seen.add(node);
    if (ts.isIdentifier(node)) {
      if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
        || ts.isPropertyAssignment(node.parent) && node.parent.name === node) return;
      const source = sources.get(key(node.getSourceFile().fileName));
      const binding = source?.evaluation.environment.readBinding(node.text);
      if (!source || !binding) return;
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
        const producer = binding.importTarget?.declaration?.getSourceFile();
        if (producer && !producer.isDeclarationFile && key(producer.fileName) !== key(sourcePath)) {
          open ??= `Cannot verify forwarded resource binding '${node.text}' from '${sourcePath}' to '${producer.fileName}'. Import the producer directly or use JIT.`;
        }
      }
      const declaration = (binding.importTarget ?? binding).declaration;
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) visit(declaration.initializer);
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
        writes.add(environment?.readValue(target.name.text) ?? null, target, fields);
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

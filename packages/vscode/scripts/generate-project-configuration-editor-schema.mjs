import { readFileSync, writeFileSync } from "node:fs";
import { isCliEntry } from "../../../scripts/is-cli-entry.mjs";

const strictSchemaUrl = new URL(
  "../../semantic-runtime/schema/aurelia.project.schema.json",
  import.meta.url,
);
const editorSchemaUrl = new URL(
  "../src/schemas/aurelia.project.jsonc.schema.json",
  import.meta.url,
);

function requiredObject(value, path) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Expected object at ${path}.`);
  }
  return value;
}

function requiredString(value, path) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Expected non-empty string at ${path}.`);
  }
  return value;
}

function requiredArray(value, path) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`Expected non-empty array at ${path}.`);
  }
  return value;
}

function optionalDescription(schema) {
  return typeof schema.description === "string" && schema.description.length > 0
    ? schema.description
    : undefined;
}

function assertExactKeys(value, expectedKeys, path) {
  const actualKeys = Object.keys(value).sort();
  const sortedExpectedKeys = [...expectedKeys].sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(sortedExpectedKeys)) {
    throw new Error(
      `${path} has fields [${actualKeys.join(", ")}], expected [${sortedExpectedKeys.join(", ")}]. `
      + "Update the editor projection deliberately when the canonical contract grows.",
    );
  }
}

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Project the strict canonical contract into completion annotations only.
 *
 * Conditions only select annotations. JSONC owns syntax; semantic-runtime
 * remains the sole authority for project meaning.
 */
export function generateProjectConfigurationEditorSchema(strictSchema) {
  const strict = requiredObject(strictSchema, "$strict");
  const rootProperties = requiredObject(strict.properties, "$strict.properties");
  assertExactKeys(
    rootProperties,
    ["$schema", "version", "frameworkProfile", "authoredSources", "findings"],
    "$strict.properties",
  );
  const version = choiceHints(rootProperties.version, "$strict.properties.version");
  const frameworkProfile = choiceHints(rootProperties.frameworkProfile, "$strict.properties.frameworkProfile");
  const profileVersion = strict.dependentSchemas?.frameworkProfile?.properties?.version?.const;
  if (!Number.isInteger(profileVersion) || !version.examples.includes(profileVersion)) {
    throw new Error("Expected frameworkProfile to require a supported configuration version.");
  }
  const compatibility = "Older readers (VS Code extension 0.5.5 or MCP 0.3.4) reject the whole file, including exclusions and finding settings.";
  const authoredSources = requiredObject(
    rootProperties.authoredSources,
    "$strict.properties.authoredSources",
  );
  const authoredSourceProperties = requiredObject(
    authoredSources.properties,
    "$strict.properties.authoredSources.properties",
  );
  assertExactKeys(
    authoredSourceProperties,
    ["excludedRoots"],
    "$strict.properties.authoredSources.properties",
  );
  const excludedRoots = requiredObject(
    authoredSourceProperties.excludedRoots,
    "$strict.properties.authoredSources.properties.excludedRoots",
  );
  const findings = requiredObject(rootProperties.findings, "$strict.properties.findings");
  const findingProperties = requiredObject(
    findings.properties,
    "$strict.properties.findings.properties",
  );
  const definitions = requiredObject(strict.$defs, "$strict.$defs");
  const disposition = requiredObject(
    definitions.findingDisposition,
    "$strict.$defs.findingDisposition",
  );
  const dispositionExamples = requiredArray(
    disposition.enum,
    "$strict.$defs.findingDisposition.enum",
  ).map((value, index) => requiredString(
    value,
    `$strict.$defs.findingDisposition.enum[${index}]`,
  ));
  const findingDispositionDescription = optionalDescription(disposition);
  const knownFindingProperties = Object.fromEntries(
    Object.entries(findingProperties)
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .map(([ruleId, rawRuleSchema]) => {
        const ruleSchema = requiredObject(
          rawRuleSchema,
          `$strict.properties.findings.properties.${ruleId}`,
        );
        const defaultDisposition = requiredString(
          ruleSchema.default,
          `$strict.properties.findings.properties.${ruleId}.default`,
        );
        if (!dispositionExamples.includes(defaultDisposition)) {
          throw new Error(`Finding '${ruleId}' has an unsupported default disposition.`);
        }
        return [ruleId, {
          ...(optionalDescription(ruleSchema) ?? findingDispositionDescription) == null
            ? {}
            : { description: optionalDescription(ruleSchema) ?? findingDispositionDescription },
          default: defaultDisposition,
          examples: dispositionExamples,
        }];
      }),
  );

  return {
    $schema: requiredString(strict.$schema, "$strict.$schema"),
    $id: "vscode://aurelia/project-configuration-jsonc-editor-assistance",
    title: "Aurelia Project Configuration Editor Assistance",
    description:
      "Offline, non-validating completion hints for aurelia.project.json. Semantic-runtime owns semantic project-configuration validation.",
    allowComments: strict.allowComments === true,
    allowTrailingCommas: strict.allowTrailingCommas === true,
    // The JSON language service also uses a predicate's const as an insertion
    // suggestion. Match the exact number without injecting it as a default.
    if: {
      required: ["version"],
      properties: {
        version: { type: "integer", minimum: profileVersion, maximum: profileVersion, doNotSuggest: true },
      },
    },
    then: {
      properties: {
        frameworkProfile: {
          ...frameworkProfile,
          description: `If older tools read this project, omit this field and use version 1. ${frameworkProfile.description ?? ""}`.trim(),
        },
      },
    },
    else: {
      properties: {
        frameworkProfile: {
          doNotSuggest: true,
          description: `Requires version ${profileVersion}. Remove this field for version 1, which rejects the whole file even if this is set to "installed".`,
        },
      },
    },
    properties: {
      version: {
        description: `Use version 1 unless you need frameworkProfile in version ${profileVersion}. ${compatibility}`,
        defaultSnippets: version.examples.map(body => ({
          body,
          description: body === profileVersion
            ? `Adds frameworkProfile. ${compatibility}`
            : "Use with older tools. Supports exclusions and finding settings without frameworkProfile.",
        })),
      },
      authoredSources: {
        description: optionalDescription(authoredSources) ?? "Authored-source membership settings.",
        properties: {
          excludedRoots: {
            ...(optionalDescription(excludedRoots) == null
              ? {}
              : { description: optionalDescription(excludedRoots) }),
            items: {
              description: "One project-relative excluded descendant root.",
            },
          },
        },
      },
      findings: {
        ...(optionalDescription(findings) == null ? {} : { description: optionalDescription(findings) }),
        properties: knownFindingProperties,
        additionalProperties: {
          description:
            "Disposition suggestions for manually entered finding IDs. Semantic-runtime determines whether an ID is known and valid.",
          examples: dispositionExamples,
        },
      },
    },
  };
}

function choiceHints(value, path) {
  const schema = requiredObject(value, path);
  const examples = requiredArray(schema.enum, `${path}.enum`);
  if (!examples.includes(schema.default)) {
    throw new Error(`Expected ${path}.default to be one of its choices.`);
  }
  return {
    ...(optionalDescription(schema) == null ? {} : { description: optionalDescription(schema) }),
    default: schema.default,
    examples,
  };
}

export function formatProjectConfigurationEditorSchema(schema) {
  return `${JSON.stringify(schema, null, 2)}\n`;
}

function readStrictSchema() {
  return JSON.parse(readFileSync(strictSchemaUrl, "utf8"));
}

function generatedText() {
  return formatProjectConfigurationEditorSchema(
    generateProjectConfigurationEditorSchema(readStrictSchema()),
  );
}

function run(command) {
  const expected = generatedText();
  if (command === "--write") {
    writeFileSync(editorSchemaUrl, expected, "utf8");
    return;
  }
  if (command === "--check") {
    const actual = readFileSync(editorSchemaUrl, "utf8");
    if (actual !== expected) {
      throw new Error(
        "Generated Aurelia project editor schema is stale. Run this script with --write.",
      );
    }
    return;
  }
  if (command == null || command === "--stdout") {
    process.stdout.write(expected);
    return;
  }
  throw new Error(`Unknown argument '${command}'. Expected --stdout, --write, or --check.`);
}

if (isCliEntry(import.meta)) {
  run(process.argv[2]);
}

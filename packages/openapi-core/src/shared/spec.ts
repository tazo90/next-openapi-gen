import { getPathItemOperations } from "../openapi/path-item.js";
import type { SchemaRefResolver } from "../schema/typescript/helpers.js";
import { getExampleForParam } from "../schema/typescript/helpers.js";
import type {
  JsonValue,
  OpenApiDocument,
  OpenApiExampleMap,
  OpenApiParameter,
  OpenApiReference,
  OpenApiSchemaLike,
} from "./types.js";

export function applyParameterExamples(
  parameters: Array<OpenApiParameter | OpenApiReference>,
  examples: OpenApiExampleMap | undefined,
  location: "query" | "header" | "cookie",
): void {
  if (!examples) {
    return;
  }

  const paramsByName = new Map(
    parameters.flatMap((parameter) => {
      if (!("in" in parameter) || !("name" in parameter) || parameter.in !== location) {
        return [];
      }
      return [[parameter.name, parameter] as const];
    }),
  );

  for (const [name, example] of Object.entries(examples)) {
    const direct = paramsByName.get(name);
    if (direct) {
      setParameterExample(direct, name, structuredClone(example));
      continue;
    }

    if (
      !example ||
      typeof example !== "object" ||
      Array.isArray(example) ||
      !("value" in example)
    ) {
      continue;
    }

    const value = example.value;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      continue;
    }

    for (const [key, nested] of Object.entries(value)) {
      const parameter = paramsByName.get(key);
      if (!parameter) {
        continue;
      }
      setParameterExample(parameter, name, {
        ...structuredClone(example),
        value: nested as JsonValue,
      });
    }
  }
}

/**
 * Adds a named example to a parameter. `example` and `examples` are mutually
 * exclusive on a Parameter Object, so the single `example` is dropped.
 */
function setParameterExample(
  parameter: OpenApiParameter,
  name: string,
  example: OpenApiExampleMap[string],
): void {
  parameter.examples = { ...parameter.examples, [name]: example };
  delete parameter.example;
}

export function cleanSpec(spec: OpenApiDocument): OpenApiDocument {
  const newSpec = structuredClone(spec);

  for (const internalKey of INTERNAL_OPENAPI_CONFIG_KEYS) {
    delete newSpec[internalKey];
  }

  // Give a parameter an example when it has none yet: every path parameter, and any
  // parameter whose schema is a `$ref`, which only resolves once the components exist.
  // An example is only added when the parameter's schema accepts it.
  if (newSpec.paths) {
    const resolveRef = createComponentSchemaResolver(newSpec);

    Object.keys(newSpec.paths).forEach((path) => {
      const pathDefinition = newSpec.paths?.[path];
      if (!pathDefinition) {
        return;
      }

      for (const [, operation] of getPathItemOperations(pathDefinition)) {
        if (!operation.parameters) {
          continue;
        }

        operation.parameters.forEach((param) => {
          if (
            !isParameterObject(param) ||
            param.example !== undefined ||
            param.examples !== undefined ||
            param.content !== undefined
          ) {
            return;
          }

          if (param.in !== "path" && !referencesComponent(param.schema)) {
            return;
          }

          const example = getExampleForParam(param.name, param.schema ?? "string", resolveRef);
          if (example !== undefined) {
            param.example = example;
          }
        });
      }
    });
  }

  return newSpec;
}

function createComponentSchemaResolver(spec: OpenApiDocument): SchemaRefResolver {
  const prefix = "#/components/schemas/";
  return (ref) => {
    if (!ref.startsWith(prefix)) {
      return undefined;
    }

    const name = ref.slice(prefix.length).replaceAll("~1", "/").replaceAll("~0", "~");
    return spec.components?.schemas?.[name];
  };
}

function referencesComponent(schema: OpenApiSchemaLike | undefined): boolean {
  if (!schema) {
    return false;
  }

  if (typeof schema.$ref === "string") {
    return true;
  }

  if (typeof schema.items === "object" && referencesComponent(schema.items)) {
    return true;
  }

  return [schema.allOf, schema.anyOf, schema.oneOf].some(
    (branches) => Array.isArray(branches) && branches.some(referencesComponent),
  );
}

const INTERNAL_OPENAPI_CONFIG_KEYS = [
  "apiDir",
  "routerType",
  "schemaDir",
  "docsUrl",
  "ui",
  "outputFile",
  "outputDir",
  "includeOpenApiRoutes",
  "ignoreRoutes",
  "schemaType",
  "schemaBackends",
  "schemaFiles",
  "defaultResponseSet",
  "responseSets",
  "errorConfig",
  "errorDefinitions",
  "openapiVersion",
  "framework",
  "next",
  "diagnostics",
  "debug",
  "authPresets",
  "excludeSchemas",
  "cache",
  "experimental",
  "arazzo",
  "overlay",
  "generatedDir",
  "watch",
  "clientSdk",
  "docs",
  "hooks",
  "basePath",
] as const;

function isParameterObject(value: OpenApiParameter | { $ref: string }): value is OpenApiParameter {
  return typeof value === "object" && value !== null && "in" in value && "name" in value;
}

export const DEFAULT_AUTH_PRESET_REPLACEMENTS: Record<string, string> = {
  bearer: "BearerAuth",
  basic: "BasicAuth",
  apikey: "ApiKeyAuth",
};

export function performAuthPresetReplacements(
  authValue: string,
  presets: Record<string, string> = DEFAULT_AUTH_PRESET_REPLACEMENTS,
): string {
  return authValue
    .split(",")
    .map((orGroup) =>
      orGroup
        .split(";")
        .map((part) => {
          const token = part.trim();
          return presets[token.toLowerCase()] || token;
        })
        .join(";"),
    )
    .join(",");
}

/**
 * Deep merge source into target. Plain objects are merged recursively,
 * arrays and primitives are replaced.
 */
export function deepMerge<T extends Record<string, unknown>>(
  target: T,
  source: Record<string, unknown>,
): T {
  for (const key of Object.keys(source)) {
    const sourceVal = source[key];
    const targetVal = target[key];
    if (
      sourceVal !== null &&
      typeof sourceVal === "object" &&
      !Array.isArray(sourceVal) &&
      targetVal !== null &&
      typeof targetVal === "object" &&
      !Array.isArray(targetVal)
    ) {
      deepMerge(targetVal as Record<string, unknown>, sourceVal as Record<string, unknown>);
    } else {
      (target as Record<string, unknown>)[key] = sourceVal;
    }
  }
  return target;
}

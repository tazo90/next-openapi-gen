import type { OpenApiSchema } from "../../shared/types.js";

/**
 * Wrap a schema as nullable. Uses `anyOf` when the base is a `$ref` composition (`allOf`),
 * otherwise sets `nullable: true` on inline schemas.
 */
// Keys that document a schema without constraining it. A schema made only of these
// (e.g. `z.json()`, `z.unknown().describe(...)`) already admits `null`.
const ANNOTATION_KEYS = new Set([
  "description",
  "title",
  "example",
  "examples",
  "default",
  "deprecated",
  "readOnly",
  "writeOnly",
  "externalDocs",
]);

function isUnconstrainedSchema(schema: OpenApiSchema): boolean {
  return Object.keys(schema).every((key) => ANNOTATION_KEYS.has(key) || key.startsWith("x-"));
}

export function applyNullableWrapper(schema: OpenApiSchema): OpenApiSchema {
  if (isUnconstrainedSchema(schema)) {
    return schema;
  }
  if (schema.$ref) {
    return {
      anyOf: [{ $ref: schema.$ref }, { type: "null" }],
    };
  }
  if (schema.allOf) {
    return { anyOf: [...schema.allOf, { type: "null" }] };
  }
  return { ...schema, nullable: true };
}

/**
 * Apply nullable semantics to a named schema reference, preserving the `$ref` branch.
 */
export function applyNullableToRef(ref: string): OpenApiSchema {
  return {
    anyOf: [{ $ref: ref }, { type: "null" }],
  };
}

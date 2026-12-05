import { Validator } from "@seriousme/openapi-schema-validator";
import { expect } from "vitest";

export type SpecValidationResult = {
  /** `true` when the document matches its version's official schema and every internal `$ref` resolves. */
  valid: boolean;
  /** `openapi` field of the document, for error messages. */
  version: string | undefined;
  /** Official OpenAPI JSON Schema errors, formatted as `instancePath: message`. */
  schemaErrors: string[];
  /** Internal `$ref` values that do not resolve, formatted as `location -> $ref`. */
  unresolvedRefs: string[];
};

// Keys whose values are user data (not OpenAPI objects), so a `$ref` key inside them is not a reference.
const DATA_KEYS = new Set(["example", "default", "const", "enum"]);
// Example Object fields holding user data.
const EXAMPLE_VALUE_KEYS = new Set(["value", "dataValue"]);
// Maps keyed by user-chosen names, where a data key name is just a name.
const NAME_MAP_KEYS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "schemas",
]);

/**
 * Validates an OpenAPI document against the official JSON Schema for its declared version
 * (3.0, 3.1 or 3.2) and checks that every internal (`#/...`) `$ref` resolves.
 *
 * Documents with versions the official schemas do not cover (for example `3.3-preview`)
 * are only checked for unresolved refs.
 */
export async function validateOpenApiDocument(document: unknown): Promise<SpecValidationResult> {
  const version =
    typeof document === "object" && document !== null && "openapi" in document
      ? String(document.openapi)
      : undefined;
  const schemaErrors: string[] = [];

  if (version && hasOfficialSchema(version)) {
    // The validator keeps a reference to and may annotate the input; never hand it the caller's object.
    const result = await new Validator().validate(structuredClone(document));

    if (!result.valid) {
      schemaErrors.push(...formatValidatorErrors(result.errors));
    }
  }

  const unresolvedRefs = findUnresolvedRefs(document);

  return {
    valid: schemaErrors.length === 0 && unresolvedRefs.length === 0,
    version,
    schemaErrors,
    unresolvedRefs,
  };
}

/**
 * Asserts that a generated document is valid for its OpenAPI version and has no dangling refs.
 * On failure the message lists the schema errors and unresolved refs instead of a bare boolean.
 */
export async function expectValidOpenApiDocument(document: unknown, label = "document") {
  const result = await validateOpenApiDocument(document);

  expect(
    { schemaErrors: result.schemaErrors, unresolvedRefs: result.unresolvedRefs },
    `${label} (OpenAPI ${result.version ?? "unknown"}) should be valid`,
  ).toEqual({ schemaErrors: [], unresolvedRefs: [] });
}

/** Returns every internal `$ref` in the document that does not resolve, as `location -> $ref`. */
export function findUnresolvedRefs(document: unknown): string[] {
  const unresolved: string[] = [];

  const visit = (node: unknown, location: string, parentKey = "", grandparentKey = "") => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, `${location}/${index}`, parentKey, grandparentKey));
      return;
    }

    if (typeof node !== "object" || node === null) {
      return;
    }

    for (const [key, value] of Object.entries(node)) {
      const childLocation = `${location}/${escapePointerSegment(key)}`;

      if (key === "$ref" && typeof value === "string") {
        if (value.startsWith("#") && resolvePointer(document, value) === undefined) {
          unresolved.push(`${location || "#"} -> ${value}`);
        }
        continue;
      }

      if (DATA_KEYS.has(key) && !NAME_MAP_KEYS.has(parentKey)) {
        continue;
      }

      if (EXAMPLE_VALUE_KEYS.has(key) && grandparentKey === "examples") {
        continue;
      }

      // `examples` is a map of Example Objects in OpenAPI but an array of values in JSON Schema.
      if (key === "examples" && Array.isArray(value)) {
        continue;
      }

      visit(value, childLocation, key, parentKey);
    }
  };

  visit(document, "#");

  return unresolved;
}

function resolvePointer(document: unknown, ref: string): unknown {
  const pointer = decodeURIComponent(ref.slice(1));

  if (pointer === "") {
    return document;
  }

  if (!pointer.startsWith("/")) {
    // Plain-name fragments (`#foo`) refer to `$anchor`s; treat them as unresolved.
    return undefined;
  }

  let current: unknown = document;

  for (const rawSegment of pointer.slice(1).split("/")) {
    const segment = rawSegment.replaceAll("~1", "/").replaceAll("~0", "~");

    if (typeof current !== "object" || current === null || !Object.hasOwn(current, segment)) {
      return undefined;
    }

    current = (current as Record<string, unknown>)[segment];
  }

  return current;
}

function escapePointerSegment(segment: string) {
  return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

function hasOfficialSchema(version: string) {
  return /^3\.[012]\.\d+$/.test(version);
}

function formatValidatorErrors(errors: unknown): string[] {
  if (typeof errors === "string") {
    return [errors];
  }

  if (!Array.isArray(errors)) {
    return errors === undefined ? ["unknown validation error"] : [JSON.stringify(errors)];
  }

  return errors.map((error: { instancePath?: string; message?: string; params?: unknown }) => {
    const params = error.params ? ` ${JSON.stringify(error.params)}` : "";
    return `${error.instancePath || "/"}: ${error.message ?? "invalid"}${params}`;
  });
}

/**
 * Returns a copy of the document that keeps a single path item plus only the components it
 * reaches through `$ref`s. The official schema validator stops at the first failing branch, so
 * isolating one path keeps an unrelated invalid operation from masking (or causing) a failure.
 */
export function isolatePath<T extends { paths?: Record<string, unknown>; components?: object }>(
  document: T,
  pathKey: string,
): T {
  const components = (document.components ?? {}) as Record<string, Record<string, unknown>>;
  const kept: Record<string, Record<string, unknown>> = {};
  const queue: unknown[] = [document.paths?.[pathKey]];

  while (queue.length > 0) {
    const node = queue.pop();

    if (Array.isArray(node)) {
      queue.push(...node);
      continue;
    }

    if (typeof node !== "object" || node === null) {
      continue;
    }

    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") {
        const match = /^#\/components\/([^/]+)\/([^/]+)$/.exec(value);

        if (match) {
          const section = match[1];
          const name = decodeURIComponent(match[2]).replaceAll("~1", "/").replaceAll("~0", "~");

          if (
            !kept[section]?.[name] &&
            components[section] &&
            Object.hasOwn(components[section], name)
          ) {
            kept[section] ??= {};
            kept[section][name] = components[section][name];
            queue.push(components[section][name]);
          }
        }
        continue;
      }

      queue.push(value);
    }
  }

  // Security schemes are referenced by name, not by `$ref`.
  if (components.securitySchemes) {
    kept.securitySchemes = components.securitySchemes;
  }

  const isolated: T = { ...document, paths: { [pathKey]: document.paths?.[pathKey] } };

  if (Object.keys(kept).length > 0) {
    isolated.components = kept;
  } else {
    delete isolated.components;
  }

  return isolated;
}

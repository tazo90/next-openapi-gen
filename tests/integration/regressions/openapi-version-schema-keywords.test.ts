import { Validator } from "@seriousme/openapi-schema-validator";
import { describe, expect, it } from "vitest";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const schemaKeywordsFixture = getProjectFixturePath("next", "app-router", "schema-keywords");
const coreFlowFixture = getProjectFixturePath("next", "app-router", "core-flow");

const OPENAPI_30_SCHEMA_KEYWORDS = new Set([
  "$ref",
  "title",
  "multipleOf",
  "maximum",
  "exclusiveMaximum",
  "minimum",
  "exclusiveMinimum",
  "maxLength",
  "minLength",
  "pattern",
  "maxItems",
  "minItems",
  "uniqueItems",
  "maxProperties",
  "minProperties",
  "required",
  "enum",
  "type",
  "allOf",
  "oneOf",
  "anyOf",
  "not",
  "items",
  "properties",
  "additionalProperties",
  "description",
  "format",
  "default",
  "nullable",
  "discriminator",
  "readOnly",
  "writeOnly",
  "xml",
  "externalDocs",
  "example",
  "deprecated",
]);

type SchemaVisitor = (schema: Record<string, unknown>, path: string) => void;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Visits every OpenAPI 3.0 schema position, skipping `x-*` extension values. */
function walkOpenApi30Schemas(schema: unknown, path: string, visit: SchemaVisitor): void {
  if (!isRecord(schema)) {
    return;
  }
  visit(schema, path);
  for (const key of ["items", "additionalProperties", "not"]) {
    walkOpenApi30Schemas(schema[key], `${path}/${key}`, visit);
  }
  for (const key of ["allOf", "anyOf", "oneOf"]) {
    const branches = schema[key];
    if (Array.isArray(branches)) {
      branches.forEach((branch, index) => {
        walkOpenApi30Schemas(branch, `${path}/${key}/${index}`, visit);
      });
    }
  }
  if (isRecord(schema.properties)) {
    for (const [name, property] of Object.entries(schema.properties)) {
      walkOpenApi30Schemas(property, `${path}/properties/${name}`, visit);
    }
  }
}

/** Collects every schema in the document: components plus parameter and media-type schemas. */
function collectDocumentSchemas(spec: Record<string, any>): Array<[string, unknown]> {
  const schemas: Array<[string, unknown]> = Object.entries(spec.components?.schemas ?? {}).map(
    ([name, schema]) => [`#/components/schemas/${name}`, schema],
  );
  const collectContent = (content: unknown, path: string) => {
    if (isRecord(content)) {
      for (const [mediaType, media] of Object.entries(content)) {
        if (isRecord(media)) {
          schemas.push([`${path}/${mediaType}`, media.schema]);
        }
      }
    }
  };
  for (const [route, pathItem] of Object.entries<Record<string, any>>(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries<Record<string, any>>(pathItem)) {
      if (!isRecord(operation)) {
        continue;
      }
      const base = `#/paths/${route}/${method}`;
      for (const parameter of (operation.parameters as Array<Record<string, any>>) ?? []) {
        schemas.push([`${base}/parameters/${parameter.name}`, parameter.schema]);
      }
      collectContent(operation.requestBody?.content, `${base}/requestBody`);
      for (const [status, response] of Object.entries<Record<string, any>>(
        operation.responses ?? {},
      )) {
        collectContent(response?.content, `${base}/responses/${status}`);
      }
    }
  }
  return schemas;
}

function findOpenApi30SchemaViolations(spec: Record<string, any>): string[] {
  const violations: string[] = [];
  for (const [path, schema] of collectDocumentSchemas(spec)) {
    walkOpenApi30Schemas(schema, path, (node, nodePath) => {
      for (const key of Object.keys(node)) {
        if (!key.startsWith("x-") && !OPENAPI_30_SCHEMA_KEYWORDS.has(key)) {
          violations.push(`${nodePath}: ${key}`);
        }
      }
      if (node.type === "null" || Array.isArray(node.type)) {
        violations.push(`${nodePath}: type ${JSON.stringify(node.type)}`);
      }
      if ("$ref" in node && Object.keys(node).some((key) => key !== "$ref")) {
        violations.push(`${nodePath}: $ref siblings`);
      }
      for (const key of ["exclusiveMinimum", "exclusiveMaximum"]) {
        if (key in node && typeof node[key] !== "boolean") {
          violations.push(`${nodePath}: numeric ${key}`);
        }
      }
    });
  }
  return violations;
}

function findNullableKeyword(value: unknown, path = "#"): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => findNullableKeyword(item, `${path}/${index}`));
  }
  if (!isRecord(value)) {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) =>
    key === "nullable" ? [`${path}/nullable`] : findNullableKeyword(child, `${path}/${key}`),
  );
}

async function expectValidSpec(spec: unknown) {
  const result = await new Validator().validate(spec as never);
  expect(result.errors ?? []).toEqual([]);
  expect(result.valid).toBe(true);
}

describe("OpenAPI version-specific schema output", () => {
  it.each([
    ["schema-keywords", schemaKeywordsFixture],
    ["core-flow", coreFlowFixture],
  ])("emits only OpenAPI 3.0 schema keywords for the %s fixture", async (_name, fixturePath) => {
    const { project, spec } = generateFixtureSpec({ fixturePath, openapiVersion: "3.0" });

    try {
      await expectValidSpec(spec);
      expect(findOpenApi30SchemaViolations(spec as Record<string, any>)).toEqual([]);
    } finally {
      project.cleanup();
    }
  });

  it.each(["3.1", "3.2"] as const)(
    "emits no OpenAPI 3.0 `nullable` keyword for the schema-keywords fixture in %s",
    async (openapiVersion) => {
      const { project, spec } = generateFixtureSpec({
        fixturePath: schemaKeywordsFixture,
        openapiVersion,
      });

      try {
        await expectValidSpec(spec);
        expect(findNullableKeyword(spec)).toEqual([]);
      } finally {
        project.cleanup();
      }
    },
  );

  it("converts Zod nullability, literals and examples for OpenAPI 3.0", () => {
    const { project, spec } = generateFixtureSpec({
      fixturePath: schemaKeywordsFixture,
      openapiVersion: "3.0",
    });

    try {
      const item = spec.components?.schemas?.CatalogItemSchema?.properties ?? {};
      expect(item.sku).toEqual({
        anyOf: [
          { type: "string", nullable: true },
          { type: "number", nullable: true },
        ],
      });
      expect(item.archivedMarker).toEqual({ nullable: true, enum: [null] });
      expect(item.kind).toEqual({ type: "string", enum: ["item"] });
      expect(item.label).toEqual({ type: "string", example: "Desk lamp" });
      expect(item.salePrice).toEqual({
        allOf: [{ $ref: "#/components/schemas/PriceSchema" }],
        description: "Discounted price, if any",
        nullable: true,
      });
      expect(item.variants).toEqual({
        type: "array",
        items: {
          anyOf: [
            { allOf: [{ $ref: "#/components/schemas/PriceSchema" }], nullable: true },
            { type: "string", nullable: true },
          ],
        },
      });
    } finally {
      project.cleanup();
    }
  });

  it("converts hand-written JSON Schema 2020-12 template components for OpenAPI 3.0", () => {
    const { project, spec } = generateFixtureSpec({
      fixturePath: schemaKeywordsFixture,
      openapiVersion: "3.0",
    });

    try {
      const rule = spec.components?.schemas?.PricingRule?.properties ?? {};
      expect(rule.id).toEqual({ type: "string", enum: ["rule"] });
      expect(rule.threshold).toEqual({
        type: "number",
        minimum: 0,
        exclusiveMinimum: true,
        maximum: 100,
        exclusiveMaximum: true,
        example: 10,
      });
      expect(rule.strict).toEqual({ type: "boolean", nullable: false });
      expect(rule.currency).toEqual({
        allOf: [{ $ref: "#/components/schemas/Currency" }],
        description: "Rule currency",
      });
      expect(rule.notCode).toEqual({
        not: { type: "string", nullable: true, maxLength: 0 },
      });
      expect(rule.nothing).toEqual({ nullable: true, enum: [null] });
      expect(rule.scope).toEqual({
        oneOf: [
          { type: "string", nullable: true },
          { type: "integer", nullable: true },
        ],
      });
      // Keywords OpenAPI 3.0 lacks move to registered `x-jsonschema-*` extensions and keep
      // their JSON Schema form, so a JSON Schema validator can still read them.
      expect(rule.limits).toMatchObject({
        "x-jsonschema-patternProperties": {
          "^x-": { type: ["number", "null"], exclusiveMinimum: 0 },
        },
      });
      expect(rule.contains).toEqual({
        type: "array",
        "x-jsonschema-contains": { type: ["string", "null"], const: "x" },
      });
      expect(rule.defs).toEqual({
        type: "object",
        properties: { nested: { type: "string", nullable: true, example: "b" } },
      });
    } finally {
      project.cleanup();
    }
  });

  it("walks every subschema keyword for OpenAPI 3.1", () => {
    const { project, spec } = generateFixtureSpec({
      fixturePath: schemaKeywordsFixture,
      openapiVersion: "3.1",
    });

    try {
      const rule = spec.components?.schemas?.PricingRule?.properties ?? {};
      expect(rule.strict).toEqual({ type: "boolean" });
      expect(rule.threshold).toEqual({
        type: "number",
        exclusiveMinimum: 0,
        exclusiveMaximum: 100,
        examples: [10, 20],
      });
      expect(rule.currency).toEqual({
        $ref: "#/components/schemas/Currency",
        description: "Rule currency",
      });
      expect(spec.components?.schemas?.CatalogItemSchema?.properties?.sku).toEqual({
        anyOf: [{ type: "string" }, { type: "number" }, { type: "null" }],
      });
    } finally {
      project.cleanup();
    }
  });
});

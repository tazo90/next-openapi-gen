import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { SchemaProcessor } from "@workspace/openapi-core/schema/typescript/schema-processor.js";
import { getTypeScriptAdapter } from "@workspace/openapi-core/shared/typescript-project.js";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const fixturePath = getProjectFixturePath("next", "app-router", "typescript-checker");

const ADDRESS_SCHEMA = {
  type: "object",
  properties: { street: { type: "string" } },
  required: ["street"],
};

const ORDER_PROPERTIES = {
  createdBy: { type: "string" },
  billing: { ...ADDRESS_SCHEMA, description: "Billing address" },
  shipping: ADDRESS_SCHEMA,
  page: { type: "number" },
  flag: { type: "boolean" },
  note: { type: "string", nullable: true },
};

const STEP_UP_SCHEMA = {
  type: "object",
  properties: {
    maxAge: { type: "number", description: "Maximum authentication age in seconds." },
    acrValues: { type: "array", items: { type: "string" } },
  },
};

const KEPT_WRITE_SCHEMA = {
  type: "object",
  properties: {
    key: { type: "string" },
    keptMs: { type: "number", description: "Milliseconds the write stayed visible." },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["key", "keptMs"],
};

// The temp copy lives outside the workspace, so it resolves the bundled TypeScript 6
// (classic compiler API); the in-repo fixture below resolves the workspace's
// TypeScript 7 (native API). Both converters must agree.
describe("TypeScript schemas through the classic checker (generated spec)", () => {
  const result = generateFixtureSpec({ fixturePath, openapiVersion: "3.0" });
  const schemas = result.spec.components?.schemas ?? {};
  afterAll(() => result.project.cleanup());

  it("drops undefined from optional properties and keeps nullability", () => {
    expect(schemas.Order?.properties).toEqual(ORDER_PROPERTIES);
  });

  it("expands a type used by two sibling properties both times", () => {
    expect(schemas.Order?.properties?.shipping).toEqual(ADDRESS_SCHEMA);
  });

  it("converts types declared outside schemaDir without object branches", () => {
    expect(schemas.UsesExternal?.properties?.stepUp).toEqual(STEP_UP_SCHEMA);
  });

  it("inlines an inferred response type no schema source can resolve", () => {
    const schema =
      result.spec.paths["/probe"]?.get?.responses?.["200"]?.content?.["application/json"]?.schema;

    expect(schema).toEqual(KEPT_WRITE_SCHEMA);
    expect(schemas).not.toHaveProperty("KeptWrite");
    expect(result.diagnostics.map((diagnostic) => diagnostic.message)).not.toContainEqual(
      expect.stringContaining('"KeptWrite"'),
    );
  });
});

describe("TypeScript schemas through the native checker", () => {
  const schemaDir = path.join(fixturePath, "src", "schemas");

  it("drops undefined from optional properties and expands repeated types", () => {
    const processor = new SchemaProcessor(schemaDir, "typescript");

    expect(processor.findSchemaDefinition("Order", "response").properties).toEqual(
      ORDER_PROPERTIES,
    );
    expect(processor.findSchemaDefinition("UsesExternal", "response").properties?.stepUp).toEqual(
      STEP_UP_SCHEMA,
    );
  });

  it("offers the checker schema for a named inferred response type", () => {
    const routeFile = path.join(fixturePath, "src", "app", "api", "probe", "route.ts");
    const [response] =
      getTypeScriptAdapter(routeFile).inferResponsesForExports(routeFile, ["GET"]).get("GET")
        ?.responses ?? [];

    expect(response).toMatchObject({ typeName: "KeptWrite", fallbackSchema: KEPT_WRITE_SCHEMA });
  });
});

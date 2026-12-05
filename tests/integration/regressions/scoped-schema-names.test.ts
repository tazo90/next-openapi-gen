import fs from "node:fs";
import path from "node:path";

import { generateProject } from "next-openapi-gen";
import { describe, expect, it } from "vitest";

import type { OpenApiDocument, OpenApiSchema } from "@workspace/openapi-core/shared/types.js";

import {
  copyProjectFixture,
  generateFixtureSpec,
  getProjectFixturePath,
  materializeTemplateVariant,
  withProjectCwd,
} from "../../helpers/test-project.js";

const fixturePath = getProjectFixturePath("next", "app-router", "scoped-schema-names");

function generate() {
  return generateFixtureSpec({ fixturePath, openapiVersion: "3.1" });
}

function componentName(ref: string | undefined): string {
  expect(ref).toMatch(/^#\/components\/schemas\//);
  return ref!.slice("#/components/schemas/".length);
}

function deref(spec: OpenApiDocument, schema: OpenApiSchema | undefined): OpenApiSchema {
  const name = componentName(schema?.$ref);
  const component = spec.components?.schemas?.[name];
  expect(component, `component ${name}`).toBeDefined();
  return component!;
}

function pathParams(spec: OpenApiDocument, routePath: string) {
  return (spec.paths?.[routePath]?.get?.parameters ?? []).filter(
    (parameter: { in?: string }) => parameter.in === "path",
  );
}

describe("same-named Zod schemas in different modules", () => {
  it("resolves a route-local schema through the route file, not the first file declaring the name", () => {
    const { project, spec } = generate();

    try {
      expect(pathParams(spec, "/items/{itemId}")).toEqual([
        expect.objectContaining({
          name: "itemId",
          schema: expect.objectContaining({ format: "uuid" }),
        }),
      ]);
      expect(pathParams(spec, "/others/{otherId}")).toEqual([
        expect.objectContaining({
          name: "otherId",
          schema: expect.objectContaining({ type: "string", minLength: 3 }),
        }),
      ]);
    } finally {
      project.cleanup();
    }
  });

  it("gives different schemas that share a name distinct, deterministic component names", () => {
    const { project, spec } = generate();

    try {
      const schemas = spec.components?.schemas ?? {};
      // The first declaration in scan order keeps the plain name.
      expect(schemas.isoDateTime).toEqual({ type: "string", minLength: 1 });
      expect(schemas.isoDateTime_Catalog).toMatchObject({ type: "string", format: "date-time" });
      expect(schemas.currencySchema).toMatchObject({ type: "string", pattern: "^[A-Z]{3}$" });
      expect(schemas.currencySchema_Catalog).toMatchObject({
        type: "object",
        required: ["code", "name"],
      });
      expect(schemas.paramsSchema).toMatchObject({ properties: { itemId: { format: "uuid" } } });
      expect(schemas.paramsSchema_OthersOtherId).toMatchObject({
        properties: { otherId: { minLength: 3 } },
      });
    } finally {
      project.cleanup();
    }
  });

  it("resolves references inside a schema module through that module", () => {
    const { project, spec } = generate();

    try {
      const invoice = spec.components?.schemas?.invoiceSchema as OpenApiSchema;
      expect(deref(spec, invoice.properties?.issuedAt)).toEqual({ type: "string", minLength: 1 });
      expect(deref(spec, invoice.properties?.currency)).toMatchObject({ type: "string" });

      const asset = spec.components?.schemas?.assetSchema as OpenApiSchema;
      expect(deref(spec, asset.properties?.purchasedAt)).toMatchObject({ format: "date-time" });
      expect(deref(spec, asset.properties?.price?.properties?.currency)).toMatchObject({
        type: "object",
      });

      const currencies = spec.components?.schemas?.currenciesResponseSchema as OpenApiSchema;
      expect(deref(spec, currencies.properties?.data?.items)).toMatchObject({ type: "object" });
    } finally {
      project.cleanup();
    }
  });

  it("resolves JSDoc and handler references through the route file's imports", () => {
    const { project, spec } = generate();

    try {
      const currencyResponse =
        spec.paths?.["/currencies"]?.post?.responses?.["200"]?.content?.["application/json"]
          ?.schema;
      expect(deref(spec, currencyResponse)).toMatchObject({ type: "object" });

      const billingBody =
        spec.paths?.["/notes/billing"]?.post?.requestBody?.content?.["application/json"]?.schema;
      const catalogBody =
        spec.paths?.["/notes/catalog"]?.post?.requestBody?.content?.["application/json"]?.schema;
      expect(deref(spec, billingBody)).toMatchObject({ properties: { text: { type: "string" } } });
      expect(deref(spec, catalogBody)).toMatchObject({
        properties: { rating: { type: "integer" } },
      });
    } finally {
      project.cleanup();
    }
  });

  it("keeps chains on a module-local schema whose name another module also declares", () => {
    const { project, spec } = generate();

    try {
      const lockInput = spec.components?.schemas?.lockInputSchema as OpenApiSchema;
      const isoDateRef = { $ref: "#/components/schemas/isoDate" };
      expect(lockInput.properties).toEqual({
        lockDate: { anyOf: [isoDateRef, { type: "null" }] },
        until: { allOf: [isoDateRef] },
        since: isoDateRef,
      });
      // Both modules declare the same `isoDate`, so they share one component.
      expect(spec.components?.schemas?.isoDate).toMatchObject({ format: "date" });
      expect(
        Object.keys(spec.components?.schemas ?? {}).filter((name) => name.startsWith("isoDate_")),
      ).toEqual([]);
    } finally {
      project.cleanup();
    }
  });
});

describe("same-named Zod schemas with the generator disk cache", () => {
  it("keeps component names when a cached route fragment is reused", async () => {
    const project = copyProjectFixture(fixturePath);

    try {
      // Route-local schemas outside schemaDir get their names while routes are processed.
      materializeTemplateVariant(project.root, "3.1", {
        cache: true,
        generatedDir: ".openapi-cache",
        schemaDir: "./src/schemas",
      });

      await withProjectCwd(project.root, () => generateProject());
      const first = readGeneratedSpec(project.root);
      expect(pathParams(first, "/others/{otherId}")).toEqual([
        expect.objectContaining({ name: "otherId" }),
      ]);

      // Only the `others` route is processed again; the `items` fragment comes from the cache.
      const otherRoute = path.join(project.root, "src/app/api/others/[otherId]/route.ts");
      fs.writeFileSync(
        otherRoute,
        fs.readFileSync(otherRoute, "utf8").replace(" * Get other", " * Get another"),
      );
      const second = await withProjectCwd(project.root, () => generateProject());
      expect(second.cached).toBe(false);

      const spec = readGeneratedSpec(project.root);
      expect(spec.paths?.["/others/{otherId}"]?.get?.summary).toBe("Get another");
      expect(spec.components?.schemas).toEqual(first.components?.schemas);
      expect(pathParams(spec, "/items/{itemId}")).toEqual(pathParams(first, "/items/{itemId}"));
      expect(pathParams(spec, "/others/{otherId}")).toEqual(pathParams(first, "/others/{otherId}"));
    } finally {
      project.cleanup();
    }
  });
});

function readGeneratedSpec(projectRoot: string): OpenApiDocument {
  return JSON.parse(
    fs.readFileSync(path.join(projectRoot, "public", "openapi.json"), "utf8"),
  ) as OpenApiDocument;
}

import { Validator } from "@seriousme/openapi-schema-validator";
import { describe, expect, it } from "vitest";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const valibotFixture = getProjectFixturePath("next", "app-router", "valibot-flow");

describe("Valibot schema source", () => {
  it.each(["3.0", "3.1", "3.2"] as const)(
    "generates a valid OpenAPI %s document from Valibot schemas",
    async (openapiVersion) => {
      const { project, spec, diagnostics } = generateFixtureSpec({
        fixturePath: valibotFixture,
        openapiVersion,
      });

      try {
        const result = await new Validator().validate(structuredClone(spec));
        expect(result.errors).toBeUndefined();
        expect(result.valid).toBe(true);
        expect(diagnostics.filter((diagnostic) => diagnostic.severity !== "info")).toEqual([]);
      } finally {
        project.cleanup();
      }
    },
  );

  it("converts Valibot objects, pipes, variants and recursion instead of emitting bare objects", () => {
    const { project, spec } = generateFixtureSpec({
      fixturePath: valibotFixture,
      openapiVersion: "3.1",
    });

    try {
      const schemas = spec.components?.schemas ?? {};

      expect(schemas.ProductSchema).toMatchObject({
        type: "object",
        properties: {
          id: { $ref: "#/components/schemas/IdSchema" },
          sku: { type: "string", pattern: "^[A-Z]{3}-\\d{4}$", examples: ["ABC-1234"] },
          name: { type: "string", minLength: 1, maxLength: 120, title: "Product name" },
          price: { $ref: "#/components/schemas/MoneySchema" },
          status: { type: "string", enum: ["draft", "active", "archived"] },
          tags: { type: "array", default: [] },
          createdAt: { type: "string", format: "date-time" },
        },
        required: ["id", "sku", "name", "price", "status", "createdAt"],
      });
      expect(schemas.IdSchema).toEqual({
        type: "string",
        format: "uuid",
        description: "Resource identifier",
      });
      expect(schemas.MoneySchema).toMatchObject({
        properties: {
          amount: { type: "integer", minimum: 0 },
          currency: { type: "string", enum: ["EUR", "USD", "GBP"] },
        },
      });

      // v.omit / v.partial derive new objects from ProductSchema.
      expect(Object.keys(schemas.CreateProductSchema?.properties ?? {})).not.toContain("id");
      expect(schemas.UpdateProductSchema).not.toHaveProperty("required");

      // v.variant becomes a discriminated oneOf.
      expect(schemas.CartActionSchema).toEqual({
        type: "object",
        discriminator: {
          propertyName: "type",
          mapping: {
            add: "#/components/schemas/AddItemActionSchema",
            remove: "#/components/schemas/RemoveItemActionSchema",
            clear: "#/components/schemas/ClearCartActionSchema",
          },
        },
        oneOf: [
          { $ref: "#/components/schemas/AddItemActionSchema" },
          { $ref: "#/components/schemas/RemoveItemActionSchema" },
          { $ref: "#/components/schemas/ClearCartActionSchema" },
        ],
      });
      expect(schemas.CartSchema).toMatchObject({
        properties: {
          discountCode: { type: ["string", "null"], pattern: "^[A-Z0-9]{4,12}$" },
          updatedAt: { type: ["string", "null"], format: "date-time" },
        },
        required: ["id", "items", "updatedAt"],
      });

      // v.lazy self-reference.
      expect(schemas.CategorySchema).toMatchObject({
        properties: {
          children: { type: "array", items: { $ref: "#/components/schemas/CategorySchema" } },
        },
      });

      expect(schemas.CustomerSchema).toMatchObject({
        additionalProperties: false,
        properties: {
          email: { type: "string", format: "email" },
          phone: { type: ["string", "null"], pattern: "^\\+" },
          preferredChannel: { $ref: "#/components/schemas/ContactChannelSchema" },
          birthDate: { type: "string", format: "date" },
          attribution: { title: "Attribution", "x-internal": true },
        },
        required: ["email", "phone", "preferredChannel"],
      });
      expect(schemas.ContactChannelSchema).toEqual({ type: "string", enum: ["email", "sms"] });
    } finally {
      project.cleanup();
    }
  });

  it("describes request inputs and response outputs of transforming schemas separately", () => {
    const { project, spec } = generateFixtureSpec({
      fixturePath: valibotFixture,
      openapiVersion: "3.1",
    });

    try {
      const schemas = spec.components?.schemas ?? {};
      expect(schemas.PaginationQuerySchema).toEqual({
        type: "object",
        properties: {
          page: { type: "string", pattern: "^\\d+$", default: "1" },
          limit: { type: "string" },
        },
      });
      expect(schemas.PaginationQuerySchemaOutput).toEqual({
        type: "object",
        properties: {
          page: { type: "integer", minimum: 1 },
          limit: { type: "number", maximum: 100 },
        },
        required: ["page"],
      });

      const listProducts = spec.paths?.["/products"]?.get;
      expect(listProducts?.parameters).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            in: "query",
            name: "page",
            required: false,
            schema: { type: "string", pattern: "^\\d+$", default: "1" },
          }),
          expect.objectContaining({
            in: "query",
            name: "status",
            schema: { type: "string", enum: ["draft", "active", "archived"] },
          }),
        ]),
      );

      // `tags` has a default, so it is always present in responses.
      expect(schemas.ProductSchemaOutput?.required).toContain("tags");
      expect(listProducts?.responses?.["200"]?.content?.["application/json"]?.schema).toEqual({
        $ref: "#/components/schemas/ProductListSchemaOutput",
      });
    } finally {
      project.cleanup();
    }
  });

  it("infers request bodies from v.parse and safeParse calls and resolves inferred types", () => {
    const { project, spec, diagnostics } = generateFixtureSpec({
      fixturePath: valibotFixture,
      openapiVersion: "3.1",
    });

    try {
      expect(spec.paths?.["/products"]?.post?.requestBody).toMatchObject({
        content: {
          "application/json": { schema: { $ref: "#/components/schemas/CreateProductSchema" } },
        },
      });
      expect(spec.paths?.["/cart"]?.post?.requestBody).toMatchObject({
        content: {
          "application/json": { schema: { $ref: "#/components/schemas/CartActionSchema" } },
        },
      });
      expect(diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "inferred-body",
            metadata: { schemaName: "CartActionSchema" },
          }),
        ]),
      );

      // `@response Product` where `type Product = v.InferOutput<typeof ProductSchema>`.
      expect(
        spec.paths?.["/products/{id}"]?.patch?.responses?.["200"]?.content?.["application/json"]
          ?.schema,
      ).toEqual({ $ref: "#/components/schemas/ProductSchemaOutput" });
    } finally {
      project.cleanup();
    }
  });
});

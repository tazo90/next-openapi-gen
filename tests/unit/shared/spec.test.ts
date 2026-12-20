import { describe, expect, it } from "vitest";

import {
  applyParameterExamples,
  cleanSpec,
  deepMerge,
  performAuthPresetReplacements,
} from "@workspace/openapi-core/shared/spec.js";

describe("spec", () => {
  it("normalizes auth preset casing while keeping unknown entries", () => {
    expect(performAuthPresetReplacements("BEARER, apiKey, custom-scheme")).toBe(
      "BearerAuth,ApiKeyAuth,custom-scheme",
    );
  });

  it("applies custom presets when provided, with user keys winning over defaults", () => {
    const custom = { bearer: "JwtAuth", oauth2: "OAuth2Auth" };
    expect(performAuthPresetReplacements("bearer", custom)).toBe("JwtAuth");
    expect(performAuthPresetReplacements("bearer,oauth2", custom)).toBe("JwtAuth,OAuth2Auth");
    expect(performAuthPresetReplacements("bearer,CustomScheme", custom)).toBe(
      "JwtAuth,CustomScheme",
    );
    expect(performAuthPresetReplacements("bearer;apikey")).toBe("BearerAuth;ApiKeyAuth");
    expect(performAuthPresetReplacements("bearer;apikey,custom")).toBe(
      "BearerAuth;ApiKeyAuth,custom",
    );
  });

  it("adds path parameter examples without clobbering existing values", () => {
    const spec = cleanSpec({
      paths: {
        "/users/{id}/{slug}/{category}": {
          get: {
            parameters: [
              { name: "id", in: "path" },
              { name: "slug", in: "path" },
              { name: "category", in: "path" },
              { name: "preset", in: "path", example: "keep-me" },
              { name: "ignored", in: "query" },
            ],
          },
        },
      },
    });

    expect(spec.paths["/users/{id}/{slug}/{category}"].get.parameters).toEqual([
      { name: "id", in: "path", example: "123" },
      { name: "slug", in: "path", example: "slug" },
      { name: "category", in: "path", example: "example" },
      { name: "preset", in: "path", example: "keep-me" },
      { name: "ignored", in: "query" },
    ]);
  });

  it("derives a parameter example from the component schema its $ref points to", () => {
    const spec = cleanSpec({
      paths: {
        "/organizations/{organizationId}/invoices": {
          get: {
            parameters: [
              {
                name: "organizationId",
                in: "path",
                schema: { $ref: "#/components/schemas/organizationIdSchema" },
              },
              {
                name: "status",
                in: "query",
                schema: { allOf: [{ $ref: "#/components/schemas/invoiceStatusSchema" }] },
              },
              {
                name: "since",
                in: "query",
                schema: {
                  anyOf: [{ $ref: "#/components/schemas/isoDateSchema" }, { type: "null" }],
                },
              },
              {
                name: "token",
                in: "query",
                schema: { $ref: "#/components/schemas/missingSchema" },
              },
              {
                name: "statuses",
                in: "query",
                schema: {
                  type: "array",
                  items: { $ref: "#/components/schemas/invoiceStatusSchema" },
                  maxItems: 2,
                },
              },
              { name: "search", in: "query", schema: { type: "string" } },
            ],
          },
        },
      },
      components: {
        schemas: {
          organizationIdSchema: { type: "string", format: "uuid" },
          invoiceStatusSchema: { type: "string", enum: ["draft", "sent"] },
          isoDateSchema: { type: "string", format: "date" },
        },
      },
    });

    expect(
      spec.paths["/organizations/{organizationId}/invoices"].get.parameters.map(
        (parameter: { name: string; example?: unknown }) => [parameter.name, parameter.example],
      ),
    ).toEqual([
      ["organizationId", "123e4567-e89b-12d3-a456-426614174000"],
      ["status", "draft"],
      ["since", "2023-01-01"],
      // A $ref that does not resolve gives no example the schema is known to accept.
      ["token", undefined],
      ["statuses", ["draft"]],
      // Only path parameters and schemas that reference a component are filled in here.
      ["search", undefined],
    ]);
  });

  it("gives a path parameter no example when its schema rejects every guess", () => {
    const spec = cleanSpec({
      paths: {
        "/items/{itemId}": {
          get: {
            parameters: [
              { name: "itemId", in: "path", schema: { type: "string", pattern: "^itm_[a-z]+$" } },
            ],
          },
        },
      },
    });

    expect(spec.paths["/items/{itemId}"].get.parameters).toEqual([
      { name: "itemId", in: "path", schema: { type: "string", pattern: "^itm_[a-z]+$" } },
    ]);
  });

  it("skips missing path definitions and operations while cleaning specs", () => {
    const spec = cleanSpec({
      paths: {
        "/users/{id}": {
          get: undefined,
        },
        "/projects/{slug}": undefined,
      },
    });

    expect(spec.paths["/users/{id}"].get).toBeUndefined();
    expect(spec.paths["/projects/{slug}"]).toBeUndefined();
  });
});

describe("applyParameterExamples", () => {
  it("replaces a parameter's single example with the named examples", () => {
    const parameters = [
      { in: "header", name: "x-request-id", schema: { type: "string" }, example: "example" },
      { in: "query", name: "filter", schema: { type: "object" }, example: { a: 1 } },
    ];

    applyParameterExamples(parameters, { "x-request-id": "req-1" }, "header");
    applyParameterExamples(parameters, { sample: { value: { filter: { a: 2 } } } }, "query");

    expect(parameters).toEqual([
      {
        in: "header",
        name: "x-request-id",
        schema: { type: "string" },
        examples: { "x-request-id": "req-1" },
      },
      {
        in: "query",
        name: "filter",
        schema: { type: "object" },
        examples: { sample: { value: { a: 2 } } },
      },
    ]);
  });
});

describe("deepMerge", () => {
  it("merges top-level keys", () => {
    const target = { a: 1 };
    const source = { b: 2 };
    deepMerge(target, source);
    expect(target).toEqual({ a: 1, b: 2 });
  });

  it("source overwrites target for primitives", () => {
    const target = { a: 1 };
    const source = { a: 2 };
    deepMerge(target, source);
    expect(target).toEqual({ a: 2 });
  });

  it("recursively merges nested plain objects", () => {
    const target = { outer: { a: 1, b: 2 } };
    const source = { outer: { b: 3, c: 4 } };
    deepMerge(target, source);
    expect(target).toEqual({ outer: { a: 1, b: 3, c: 4 } });
  });

  it("preserves existing nested keys from target when source does not provide them", () => {
    const target = {
      requestBody: {
        content: { "application/json": { schema: { $ref: "#/components/schemas/Foo" } } },
      },
    };
    const source = { requestBody: { required: true } };
    deepMerge(target, source);
    expect(target).toEqual({
      requestBody: {
        content: { "application/json": { schema: { $ref: "#/components/schemas/Foo" } } },
        required: true,
      },
    });
  });

  it("replaces arrays instead of merging them", () => {
    const target = { tags: ["a", "b"] };
    const source = { tags: ["c"] };
    deepMerge(target, source);
    expect(target).toEqual({ tags: ["c"] });
  });

  it("replaces target value when source is an object and target is a primitive", () => {
    const target = { x: 5 };
    const source = { x: { nested: true } };
    deepMerge(target, source);
    expect(target).toEqual({ x: { nested: true } });
  });

  it("replaces target value when source is a primitive and target is an object", () => {
    const target = { x: { nested: true } };
    const source = { x: "replaced" };
    deepMerge(target, source);
    expect(target).toEqual({ x: "replaced" });
  });

  it("handles null source values as replacement", () => {
    const target = { a: { nested: true } };
    const source = { a: null };
    deepMerge(target, source);
    expect(target).toEqual({ a: null });
  });

  it("returns target unchanged for empty source", () => {
    const target = { a: 1 };
    deepMerge(target, {});
    expect(target).toEqual({ a: 1 });
  });
});

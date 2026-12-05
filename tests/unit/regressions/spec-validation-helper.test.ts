import { describe, expect, it } from "vitest";

import {
  findUnresolvedRefs,
  isolatePath,
  validateOpenApiDocument,
} from "../../helpers/spec-validation.js";

const okResponse = { "200": { description: "OK" } };

describe("spec validation helper", () => {
  it("accepts a minimal valid document for each supported version", async () => {
    for (const openapi of ["3.0.3", "3.1.0", "3.2.0"]) {
      const result = await validateOpenApiDocument({
        openapi,
        info: { title: "t", version: "1" },
        paths: { "/a": { get: { responses: okResponse } } },
      });

      expect({ openapi, ...result }).toMatchObject({
        openapi,
        valid: true,
        schemaErrors: [],
        unresolvedRefs: [],
      });
    }
  });

  it("reports schema errors the generator has produced before", async () => {
    const emptyResponses = await validateOpenApiDocument({
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      paths: { "/a": { get: { responses: {} } } },
    });
    const nullType30 = await validateOpenApiDocument({
      openapi: "3.0.3",
      info: { title: "t", version: "1" },
      paths: {},
      components: { schemas: { N: { type: "null" } } },
    });

    expect(emptyResponses.valid).toBe(false);
    expect(emptyResponses.schemaErrors.join("\n")).toContain("/paths/~1a/get/responses");
    expect(nullType30.valid).toBe(false);
  });

  it("finds dangling internal refs, decoding JSON Pointer escapes", () => {
    const document = {
      paths: {
        "/a": {
          get: {
            responses: {
              "200": { $ref: "#/components/responses/Missing" },
              "201": { $ref: "#/components/responses/a~1b" },
            },
          },
        },
      },
      components: { responses: { "a/b": { description: "slash" } } },
    };

    expect(findUnresolvedRefs(document)).toEqual([
      "#/paths/~1a/get/responses/200 -> #/components/responses/Missing",
    ]);
  });

  it("ignores $ref keys inside example and default values but not inside properties", () => {
    const document = {
      components: {
        schemas: {
          A: {
            type: "object",
            example: { $ref: "#/not/a/ref" },
            default: { $ref: "#/not/a/ref" },
            properties: { default: { $ref: "#/components/schemas/Missing" } },
          },
        },
        examples: { E: { value: { $ref: "#/not/a/ref" } } },
      },
    };

    expect(findUnresolvedRefs(document)).toEqual([
      "#/components/schemas/A/properties/default -> #/components/schemas/Missing",
    ]);
  });

  it("isolates a path with only the components it reaches", () => {
    const document = {
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      paths: {
        "/a": { get: { responses: { "200": { $ref: "#/components/responses/R" } } } },
        "/b": { get: { responses: {} } },
      },
      components: {
        responses: {
          R: {
            description: "r",
            content: { "application/json": { schema: { $ref: "#/components/schemas/S" } } },
          },
        },
        schemas: { S: { type: "string" }, Unused: { type: "null" } },
      },
    };

    const isolated = isolatePath(document, "/a");

    expect(Object.keys(isolated.paths)).toEqual(["/a"]);
    expect(isolated.components).toEqual({
      responses: { R: document.components.responses.R },
      schemas: { S: { type: "string" } },
    });
  });
});

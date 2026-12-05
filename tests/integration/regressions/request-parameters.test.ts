import { describe, expect, it } from "vitest";

import type { OpenApiParameter } from "@workspace/openapi-core/shared/types.js";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const fixturePath = getProjectFixturePath("next", "app-router", "request-parameters");

function parametersOf(
  spec: ReturnType<typeof generateFixtureSpec>["spec"],
  path: string,
  method: "get" | "post",
): OpenApiParameter[] {
  return (spec.paths?.[path]?.[method]?.parameters ?? []) as OpenApiParameter[];
}

describe("request parameter generation", () => {
  it("follows an aliased Zod schema for @pathParams", () => {
    const { project, spec } = generateFixtureSpec({ fixturePath });

    try {
      expect(parametersOf(spec, "/items/{id}", "get")).toEqual([
        expect.objectContaining({
          in: "path",
          name: "id",
          required: true,
          description: "Item identifier",
          schema: expect.objectContaining({ type: "string", format: "uuid" }),
        }),
      ]);
    } finally {
      project.cleanup();
    }
  });

  it("flattens z.intersection and .and() schemas into query and header parameters", () => {
    const { diagnostics, project, spec } = generateFixtureSpec({ fixturePath });

    try {
      const search = parametersOf(spec, "/search", "get");
      expect(search.map(({ in: location, name, required }) => [location, name, required])).toEqual([
        ["query", "page", false],
        ["query", "q", true],
        ["header", "x-tenant-id", true],
        ["header", "x-request-id", false],
      ]);
      expect(search.find((parameter) => parameter.name === "q")?.description).toBe("Search text");

      const sort = parametersOf(spec, "/search", "post");
      expect(sort.map(({ name, required }) => [name, required])).toEqual([
        ["page", false],
        ["sort", true],
      ]);
      expect(sort[1]?.schema).toMatchObject({ enum: ["asc", "desc"] });
      expect(diagnostics.some((diagnostic) => diagnostic.code === "empty-parameters-schema")).toBe(
        false,
      );
    } finally {
      project.cleanup();
    }
  });

  it("never emits both example and examples on a parameter", () => {
    const { project, spec } = generateFixtureSpec({ fixturePath });

    try {
      const session = parametersOf(spec, "/session", "get");
      const requestId = session.find((parameter) => parameter.name === "x-request-id");
      const cookie = session.find((parameter) => parameter.in === "cookie");

      expect(requestId?.examples).toEqual({ example: { value: "req-1" } });
      expect(requestId).not.toHaveProperty("example");
      expect(cookie?.examples).toBeDefined();
      expect(cookie).not.toHaveProperty("example");

      for (const pathItem of Object.values(spec.paths ?? {})) {
        for (const operation of Object.values(pathItem ?? {})) {
          for (const parameter of (operation as { parameters?: OpenApiParameter[] }).parameters ??
            []) {
            expect("example" in parameter && "examples" in parameter).toBe(false);
          }
        }
      }
    } finally {
      project.cleanup();
    }
  });

  it("drops an Authorization header parameter with a diagnostic", () => {
    const { diagnostics, project, spec } = generateFixtureSpec({ fixturePath });

    try {
      const session = parametersOf(spec, "/session", "get");
      expect(session.map(({ in: location, name }) => [location, name])).toEqual([
        ["header", "x-request-id"],
        ["cookie", "session"],
      ]);
      expect(diagnostics).toContainEqual(
        expect.objectContaining({
          code: "ignored-header-parameter",
          severity: "warning",
          routePath: "/session",
          metadata: expect.objectContaining({ name: "authorization" }),
        }),
      );
    } finally {
      project.cleanup();
    }
  });

  it("marks the querystring parameter required when its schema has required properties", () => {
    const { project, spec } = generateFixtureSpec({ fixturePath, openapiVersion: "3.2" });

    try {
      expect(parametersOf(spec, "/reports", "get")).toEqual([
        expect.objectContaining({ in: "querystring", name: "filter", required: true }),
      ]);
    } finally {
      project.cleanup();
    }
  });
});

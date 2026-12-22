import { describe, expect, it } from "vitest";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const honoRoutingFixture = getProjectFixturePath("hono", "routing");

function listOperations(paths: Record<string, Record<string, unknown>> | undefined): string[] {
  return Object.entries(paths ?? {})
    .flatMap(([routePath, pathItem]) =>
      Object.keys(pathItem)
        .filter((key) =>
          ["get", "put", "post", "delete", "options", "head", "patch", "trace"].includes(key),
        )
        .map((method) => `${method.toUpperCase()} ${routePath}`),
    )
    .toSorted();
}

describe("Hono call-expression route discovery", () => {
  it("emits only router calls, with mount and basePath prefixes and converted paths", () => {
    const { project, spec } = generateFixtureSpec({
      fixturePath: honoRoutingFixture,
      openapiVersion: "3.1",
    });

    try {
      expect(listOperations(spec.paths as Record<string, Record<string, unknown>>)).toEqual(
        [
          "DELETE /api/any",
          "GET /api/admin/stats",
          "GET /api/any",
          "GET /api/chained/items",
          "GET /api/chained/items/{itemId}/notes",
          "GET /api/chained/mounted/stats",
          "GET /api/files/{wildcard}",
          "GET /api/multi-a",
          "GET /api/multi-b",
          "GET /api/optional",
          "GET /api/optional/{slug}",
          "GET /api/posts",
          "GET /api/posts/{postId}",
          "GET /api/regex/{id}",
          "GET /api/repos/{org}-{repo}",
          "GET /api/template",
          "GET /api/tenant",
          "GET /api/v1/ping",
          "HEAD /api/head",
          "OPTIONS /api/preflight",
          "PATCH /api/any",
          "POST /api/any",
          "POST /api/chained/items/{itemId}/archive",
          "POST /api/multi-a",
          "POST /api/multi-b",
          "PUT /api/any",
        ].toSorted(),
      );
    } finally {
      project.cleanup();
    }
  });

  it("reads JSDoc per chained call instead of reusing the statement comment", () => {
    const { project, spec } = generateFixtureSpec({
      fixturePath: honoRoutingFixture,
      openapiVersion: "3.1",
    });

    try {
      expect(spec.paths?.["/api/tenant"]?.get?.summary).toBe("Report the current tenant.");
      expect(spec.paths?.["/api/admin/stats"]?.get?.summary).toBe("Admin statistics.");
      expect(spec.paths?.["/api/posts"]?.get?.summary).toBe("List posts.");
      expect(spec.paths?.["/api/posts/{postId}"]?.get?.summary).toBe("Load a post.");
      expect(spec.paths?.["/api/v1/ping"]?.get?.summary).toBe("Ping the v1 API.");
      expect(spec.paths?.["/api/chained/items"]?.get?.summary).not.toBe(
        "Chained application, one comment for the whole chain.",
      );
      expect(spec.paths?.["/api/chained/items/{itemId}/notes"]?.get?.summary).not.toBe(
        "Chained application, one comment for the whole chain.",
      );
    } finally {
      project.cleanup();
    }
  });
});

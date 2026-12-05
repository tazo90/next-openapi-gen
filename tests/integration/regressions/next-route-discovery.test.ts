import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const routeDiscoveryFixture = getProjectFixturePath("next", "app-router", "route-discovery");

describe("Next.js App Router route discovery", () => {
  let generated: ReturnType<typeof generateFixtureSpec>;

  beforeAll(() => {
    generated = generateFixtureSpec({ fixturePath: routeDiscoveryFixture, openapiVersion: "3.1" });
  });

  afterAll(() => {
    generated?.project.cleanup();
  });

  it("documents handlers exported through specifiers, re-exports, and destructuring", () => {
    const { diagnostics, spec } = generated;
    const catalog = spec.paths?.["/catalog/items"];
    expect(catalog?.get).toMatchObject({ summary: "List catalog items" });
    expect(catalog?.get?.responses?.["200"]).toMatchObject({
      content: {
        "application/json": {
          schema: { type: "array", items: { $ref: "#/components/schemas/CatalogItem" } },
        },
      },
    });
    expect(catalog?.post).toMatchObject({
      summary: "Create a catalog item",
      requestBody: {
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/CreateCatalogItemBody" },
          },
        },
      },
    });
    expect(catalog?.post?.responses?.["201"]).toBeDefined();

    expect(spec.paths?.["/health"]?.get).toMatchObject({ summary: "Health check" });
    expect(spec.paths?.["/health"]?.get?.responses?.["200"]).toMatchObject({
      content: {
        "application/json": { schema: { $ref: "#/components/schemas/HealthStatus" } },
      },
    });
    expect(Object.keys(spec.paths?.["/health"] ?? {})).not.toContain("head");

    expect(spec.paths?.["/auth/{nextauth}"]?.get).toMatchObject({
      summary: "Auth.js endpoints",
    });
    expect(spec.paths?.["/auth/{nextauth}"]?.post).toMatchObject({
      summary: "Auth.js endpoints",
    });
    expect(spec.paths?.["/mcp"]?.get).toMatchObject({ summary: "MCP transport" });
    expect(spec.paths?.["/mcp"]?.post).toMatchObject({ summary: "MCP transport" });

    const unresolved = diagnostics.filter(
      (diagnostic) => diagnostic.code === "route-handler-unresolved",
    );
    expect(
      unresolved.map((diagnostic) => [diagnostic.routePath, diagnostic.metadata?.exportName]),
    ).toEqual(
      expect.arrayContaining([
        ["/auth/{nextauth}", "GET"],
        ["/auth/{nextauth}", "POST"],
        ["/mcp", "GET"],
        ["/mcp", "POST"],
      ]),
    );
    // Explicit @response on the re-export and a locally resolved handler need no hint.
    expect(unresolved.some((diagnostic) => diagnostic.routePath === "/health")).toBe(false);
    expect(unresolved.some((diagnostic) => diagnostic.routePath === "/catalog/items")).toBe(false);
  });

  it("skips private folders and decodes %5F-escaped underscores", () => {
    const { spec } = generated;
    const paths = Object.keys(spec.paths ?? {});
    expect(paths.some((routePath) => routePath.includes("_internal"))).toBe(false);
    expect(paths.some((routePath) => routePath.includes("sync"))).toBe(false);
    expect(spec.paths?.["/_well-known"]?.get).toMatchObject({
      summary: "URL-encoded underscore folder: routed as /_well-known",
    });
  });

  it("documents optional catch-all routes with and without the segment", () => {
    const { spec } = generated;
    const basePath = spec.paths?.["/docs"]?.get;
    const slugPath = spec.paths?.["/docs/{slug}"]?.get;
    expect(basePath).toMatchObject({ summary: "Read a documentation page" });
    expect(basePath?.parameters ?? []).toEqual([]);
    expect(slugPath?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ in: "path", name: "slug", required: true }),
      ]),
    );
    expect(basePath?.operationId).not.toBe(slugPath?.operationId);
  });

  it("accepts typed route contexts and reports missing path param types once per route", () => {
    const { diagnostics } = generated;
    const missing = diagnostics.filter(
      (diagnostic) => diagnostic.code === "missing-path-params-type",
    );
    expect(missing.some((diagnostic) => diagnostic.routePath === "/projects/{projectId}")).toBe(
      false,
    );
    expect(missing.filter((diagnostic) => diagnostic.routePath === "/tasks/{taskId}")).toHaveLength(
      1,
    );
  });
});

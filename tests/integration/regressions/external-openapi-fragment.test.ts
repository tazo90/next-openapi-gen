import fs from "node:fs";
import path from "node:path";

import { OpenApiGenerator } from "next-openapi-gen";
import { describe, expect, it } from "vitest";

import {
  createTempProject,
  withProjectCwd,
  writeAppRoute,
  writeJsonFile,
  writeOpenApiTemplate,
} from "../../helpers/test-project.js";

// The shape the README's oRPC script writes: `paths`, `components` and `tags` from
// `@orpc/openapi`, with the handler prefix already on each path.
const orpcFragment = {
  paths: {
    "/rpc/planets": {
      get: {
        operationId: "planet.list",
        tags: ["Planets"],
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: { type: "array", items: { $ref: "#/components/schemas/Planet" } },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Planet: {
        type: "object",
        properties: { id: { type: "integer" }, name: { type: "string" } },
        required: ["id", "name"],
      },
    },
  },
  tags: [{ name: "Planets" }],
};

describe("external OpenAPI fragments through schemaFiles", () => {
  it("merges another generator's paths and components next to discovered routes", () => {
    const project = createTempProject("nxog-external-fragment-");

    try {
      writeJsonFile(path.join(project.root, "openapi", "orpc.json"), orpcFragment);
      writeOpenApiTemplate(project.root, {
        info: { title: "Acme API", version: "2.0.0" },
        schemaFiles: ["./openapi/orpc.json"],
        ignoreRoutes: ["/rpc/*"],
      });
      writeAppRoute(
        project.root,
        ["health"],
        `/**
 * Health check
 * @response { ok: boolean }
 */
export async function GET() {
  return Response.json({ ok: true });
}
`,
      );
      // The oRPC handler's catch-all route: covered by the fragment, so ignored here.
      writeAppRoute(
        project.root,
        ["rpc", "[[...rest]]"],
        `export async function GET() {
  return new Response(null);
}
export const POST = GET;
`,
      );

      const spec = withProjectCwd(project.root, () =>
        new OpenApiGenerator({ templatePath: "next.openapi.json" }).generate(),
      );

      expect(Object.keys(spec.paths ?? {}).toSorted()).toEqual(["/health", "/rpc/planets"]);
      expect(spec.paths?.["/rpc/planets"]?.get).toEqual(orpcFragment.paths["/rpc/planets"].get);
      expect(spec.components?.schemas?.Planet).toEqual(orpcFragment.components.schemas.Planet);
      expect(spec.tags).toContainEqual(expect.objectContaining({ name: "Planets" }));
      expect(spec.info).toMatchObject({ title: "Acme API", version: "2.0.0" });
    } finally {
      fs.rmSync(project.root, { recursive: true, force: true });
    }
  });
});

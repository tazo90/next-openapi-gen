import { describe, expect, it } from "vitest";

import type { OpenApiDocument, OpenApiSchema } from "@workspace/openapi-core/shared/types.js";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const fixturePath = getProjectFixturePath("next", "app-router", "scoped-type-names");

function responseSchema(spec: OpenApiDocument, routePath: string): OpenApiSchema {
  const schema = spec.paths?.[routePath]?.get?.responses?.["200"]?.content?.["application/json"]
    ?.schema as OpenApiSchema | undefined;
  const ref = schema?.$ref;
  expect(ref).toMatch(/^#\/components\/schemas\//);
  return spec.components?.schemas?.[ref!.slice("#/components/schemas/".length)] as OpenApiSchema;
}

describe("same-named TypeScript types in different modules", () => {
  it("resolves types referenced by an interface through the interface's own module", () => {
    const { project, spec } = generateFixtureSpec({ fixturePath, openapiVersion: "3.1" });

    try {
      const invoice = responseSchema(spec, "/inv");
      const task = responseSchema(spec, "/tasks");

      expect(invoice.properties?.status).toMatchObject({ enum: ["draft", "paid"] });
      expect(invoice.properties?.meta).toMatchObject({ required: ["invoiceNo"] });
      expect(task.properties?.status).toMatchObject({ enum: ["open", "done"] });
      expect(task.properties?.meta).toMatchObject({ required: ["assignee"] });
    } finally {
      project.cleanup();
    }
  });

  it("resolves a JSDoc type through the route file's imports", () => {
    const { project, spec } = generateFixtureSpec({ fixturePath, openapiVersion: "3.1" });

    try {
      expect(responseSchema(spec, "/tasks/meta")).toMatchObject({
        properties: { assignee: { type: "string" } },
        required: ["assignee"],
      });
      expect(spec.components?.schemas?.Meta).toMatchObject({ required: ["invoiceNo"] });
      expect(spec.components?.schemas?.Meta_Tasks).toMatchObject({ required: ["assignee"] });
    } finally {
      project.cleanup();
    }
  });
});

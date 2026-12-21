import { Validator } from "@seriousme/openapi-schema-validator";
import { describe, expect, it } from "vitest";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const honoFixture = getProjectFixturePath("hono", "handler-inference");
const expressFixture = getProjectFixturePath("express", "handler-inference");
const nextFixture = getProjectFixturePath("next", "app-router", "handler-shapes");

const createPostBody = {
  content: {
    "application/json": {
      schema: { $ref: "#/components/schemas/CreatePostSchema" },
    },
  },
};

async function expectValidSpec(spec: unknown) {
  const result = await new Validator().validate(spec);
  expect(result).toMatchObject({ valid: true });
}

function generate(fixturePath: string) {
  return generateFixtureSpec({ fixturePath, openapiVersion: "3.1" });
}

// Type-checked fixtures take 3-4s under coverage in CI, too close to the 5s default.
describe("handler-only inference (no JSDoc)", { timeout: 30_000 }, () => {
  it("infers Hono call-expression handlers, including concise arrow bodies", async () => {
    const { project, spec } = generate(honoFixture);

    try {
      await expectValidSpec(spec);
      expect(spec.paths?.["/posts"]?.post).toMatchObject({
        requestBody: createPostBody,
        responses: { "201": { content: { "application/json": {} } } },
      });
      expect(spec.paths?.["/posts"]?.get?.responses).toMatchObject({
        "200": {
          content: {
            "application/json": { schema: { type: "array", items: { type: "object" } } },
          },
        },
      });
      expect(spec.paths?.["/posts/{id}"]?.delete?.responses).toEqual({
        "204": { description: "No Content" },
      });
    } finally {
      project.cleanup();
    }
  });

  it("infers Express request bodies from req.body validation", async () => {
    const { project, spec } = generate(expressFixture);

    try {
      await expectValidSpec(spec);
      expect(spec.paths?.["/posts"]?.post?.requestBody).toMatchObject(createPostBody);
    } finally {
      project.cleanup();
    }
  });

  it("infers wrapped, satisfies-checked, typed, and concise Next.js handlers", async () => {
    const { project, spec } = generate(nextFixture);

    try {
      await expectValidSpec(spec);
      expect(spec.paths?.["/posts"]?.get).toMatchObject({
        parameters: [{ in: "query", name: "q" }],
        responses: {
          "200": {
            content: {
              "application/json": {
                schema: { type: "object", properties: { items: { type: "array" } } },
              },
            },
          },
        },
      });
      expect(spec.paths?.["/posts"]?.post).toMatchObject({
        requestBody: createPostBody,
        responses: { "201": {} },
      });
      expect(spec.paths?.["/status"]?.get?.responses).toMatchObject({
        "200": {
          content: {
            "application/json": {
              schema: { type: "object", properties: { ok: { type: "boolean" } } },
            },
          },
        },
      });
      expect(spec.paths?.["/status"]?.put?.requestBody).toMatchObject({
        content: {
          "application/json": { schema: { $ref: "#/components/schemas/UpdatePostSchema" } },
        },
      });
    } finally {
      project.cleanup();
    }
  });

  it("emits a default response and a warning when nothing is documented or inferred", async () => {
    const { diagnostics, project, spec } = generate(nextFixture);

    try {
      await expectValidSpec(spec);
      expect(spec.paths?.["/jobs"]?.post?.responses).toEqual({
        default: { description: "Default response" },
      });
      expect(diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "missing-response",
            severity: "warning",
            routePath: "/jobs",
          }),
        ]),
      );
    } finally {
      project.cleanup();
    }
  });
});

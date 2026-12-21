import { Validator } from "@seriousme/openapi-schema-validator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

type GeneratedFixture = ReturnType<typeof generateFixtureSpec>;

// Each fixture is generated once: the Next.js checker path resolves route files
// relative to the working directory, so a second in-process run from another
// temp copy would not reach the TypeScript checker.
const generated = new Map<string, GeneratedFixture>();

function generate(fixturePath: string): GeneratedFixture {
  const result = generated.get(fixturePath);
  if (!result) {
    throw new Error(`Fixture ${fixturePath} was not generated`);
  }
  return result;
}

// Type-checked fixtures take 3-4s under coverage in CI, too close to the 5s default.
describe("handler-only inference (no JSDoc)", { timeout: 30_000 }, () => {
  beforeAll(() => {
    for (const fixturePath of [honoFixture, expressFixture, nextFixture]) {
      generated.set(fixturePath, generateFixtureSpec({ fixturePath, openapiVersion: "3.1" }));
    }
  }, 30_000);

  afterAll(() => {
    generated.forEach(({ project }) => project.cleanup());
  });

  it("infers Hono call-expression handlers, including concise arrow bodies", async () => {
    const { spec } = generate(honoFixture);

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
  });

  it("infers Express request bodies from req.body validation", async () => {
    const { spec } = generate(expressFixture);

    await expectValidSpec(spec);
    expect(spec.paths?.["/posts"]?.post?.requestBody).toMatchObject(createPostBody);
  });

  it("infers wrapped, satisfies-checked, typed, and concise Next.js handlers", async () => {
    const { spec } = generate(nextFixture);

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
  });

  it("infers Hono context responses, HTTPException, and parseAsync bodies", async () => {
    const { spec } = generate(honoFixture);

    expect(spec.paths?.["/health"]?.get?.responses).toEqual({
      "200": {
        description: "Successful response",
        content: { "text/plain": { schema: { type: "string" } } },
      },
    });
    expect(spec.paths?.["/posts/{id}"]?.get?.responses).toMatchObject({
      "200": {
        content: {
          "application/json": {
            schema: { type: "object", properties: { title: { type: "string" } } },
          },
        },
      },
      "401": { description: "Unauthorized" },
      "404": { description: "Not Found" },
    });
    expect(spec.paths?.["/posts/{id}"]?.patch).toMatchObject({
      requestBody: {
        content: {
          "application/json": { schema: { $ref: "#/components/schemas/UpdatePostSchema" } },
        },
      },
      responses: {
        "200": { description: "Successful response" },
        "400": {
          description: "Bad Request",
          content: {
            "application/json": {
              schema: { type: "object", properties: { error: { type: "string" } } },
            },
          },
        },
      },
    });
    expect(spec.paths?.["/posts/{id}/latest"]?.get?.responses).toMatchObject({
      "307": { description: "Redirect response", headers: { Location: {} } },
    });
  });

  it("infers Express res helpers, including chained status codes", async () => {
    const { spec } = generate(expressFixture);

    expect(spec.paths?.["/health"]?.get?.responses).toEqual({
      "200": {
        description: "Successful response",
        content: { "text/html": { schema: { type: "string" } } },
      },
    });
    expect(spec.paths?.["/posts"]?.post?.responses).toMatchObject({ "201": {} });
    expect(spec.paths?.["/posts/{id}"]?.get?.responses).toMatchObject({
      "200": { content: { "application/json": {} } },
      "404": { description: "Not Found", content: { "application/json": {} } },
    });
    expect(spec.paths?.["/posts/{id}/latest"]?.get?.responses).toMatchObject({
      "301": { description: "Redirect response" },
    });
    expect(spec.paths?.["/posts/{id}"]?.delete?.responses).toEqual({
      "204": { description: "No Content" },
    });
  });

  it("infers Next.js status-only responses and single-argument Response.json payloads", async () => {
    const { spec } = generate(nextFixture);

    expect(spec.paths?.["/posts/{id}"]?.get?.responses).toMatchObject({
      "200": {
        description: "Successful response",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: { id: { type: "string" }, title: { type: "string" } },
            },
          },
        },
      },
      "401": { description: "Unauthorized" },
      "404": { description: "Not Found" },
    });
  });

  it("emits a default response and a warning when nothing is documented or inferred", async () => {
    const { diagnostics, spec } = generate(nextFixture);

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
  });
});

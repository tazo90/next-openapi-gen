import { afterAll, describe, expect, it } from "vitest";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const fixturePath = getProjectFixturePath("next", "app-router", "typescript-schemas");

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

describe.each(["3.0", "3.1"] as const)("TypeScript AST schemas (OpenAPI %s)", (openapiVersion) => {
  const result = generateFixtureSpec({ fixturePath, openapiVersion });
  const { paths } = result.spec;
  const schemas = result.spec.components?.schemas ?? {};
  const jsonSchema = (response: { content?: Record<string, { schema?: unknown }> } | undefined) =>
    response?.content?.["application/json"]?.schema;
  afterAll(() => result.project.cleanup());

  it("emits types whose names start with T and a capital letter", () => {
    expect(jsonSchema(paths["/people"]?.get?.responses?.["200"])).toEqual(ref("TPerson"));
    expect(schemas.TPerson).toEqual({
      type: "object",
      properties: { home: { type: "string" } },
      required: ["home"],
    });
    expect(schemas.TUser).toBeDefined();
  });

  it("keeps the array of an @body array type", () => {
    expect(paths["/people"]?.post?.requestBody?.content?.["application/json"]?.schema).toEqual({
      type: "array",
      items: ref("TUser"),
    });
  });

  it("names instantiated generics with valid component keys", () => {
    const pageKey = "Page_TUser_";
    expect(jsonSchema(paths["/pages"]?.get?.responses?.["200"])).toEqual(ref(pageKey));
    expect(schemas[pageKey]).toEqual({
      type: "object",
      properties: {
        items: { type: "array", items: schemas.TUser },
        total: { type: "number" },
      },
      required: ["items", "total"],
    });
    for (const key of Object.keys(schemas)) {
      expect(key).toMatch(/^[a-zA-Z0-9.\-_]+$/);
    }
    expect(schemas).not.toHaveProperty("Page");
    expect(
      result.diagnostics.filter((diagnostic) => diagnostic.code === "schema-not-found"),
    ).toEqual([]);
  });

  it("keeps string-literal keys, so header parameters survive", () => {
    const headers = paths["/keys"]?.get?.parameters?.filter(
      (parameter) => "in" in parameter && parameter.in === "header",
    );
    expect(
      headers?.map((parameter) => ["name" in parameter && parameter.name, parameter.required]),
    ).toEqual([
      ["x-api-key", true],
      ["x-opt", false],
    ]);
  });

  it("keeps required keys through Pick and Omit", () => {
    const required = (path: string) =>
      Object.fromEntries(
        (paths[path]?.get?.parameters ?? []).flatMap((parameter) =>
          "in" in parameter && parameter.in === "query"
            ? [[parameter.name, parameter.required]]
            : [],
        ),
      );
    expect(required("/keys")).toEqual({ q: true, page: false });
    expect(required("/orders")).toEqual({ q: true, page: false });
    expect(schemas.PickQuery?.required).toEqual(["q"]);
    expect(schemas.OmitQuery?.required).toEqual(["q"]);
  });

  it("inherits required keys from extended interfaces and marks readonly properties", () => {
    expect(schemas.Child?.required).toEqual(["id", "name", "ro"]);
    expect(schemas.Child?.properties?.ro).toEqual({ type: "string", readOnly: true });
  });

  it("does not mark optional request body properties nullable", () => {
    expect(schemas.Thing).toEqual({
      type: "object",
      properties: { a: { type: "string" }, b: { type: "string" } },
      required: ["a"],
    });
  });

  it("applies Exclude to unions that mix literals and objects", () => {
    expect(schemas.ApprovalView?.properties?.status).toEqual({
      anyOf: [
        {
          type: "object",
          properties: { type: { type: "string", enum: ["denied"] }, reason: { type: "string" } },
          required: ["type", "reason"],
        },
        {
          type: "object",
          properties: { type: { type: "string", enum: ["pending"] }, token: { type: "string" } },
          required: ["type", "token"],
        },
      ],
    });
  });

  it("emits anyOf for unions, like Zod", () => {
    expect(schemas.Shape).toHaveProperty("anyOf");
    expect(schemas.Shape).not.toHaveProperty("oneOf");
  });
});

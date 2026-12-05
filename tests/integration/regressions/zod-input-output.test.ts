import { describe, expect, it } from "vitest";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const fixturePath = getProjectFixturePath("next", "app-router", "zod-input-output");

function generate() {
  return generateFixtureSpec({ fixturePath, openapiVersion: "3.1" });
}

function bodyRef(spec: ReturnType<typeof generate>["spec"], path: string, method: string) {
  const operation = (spec.paths?.[path] as Record<string, any>)?.[method];
  return operation?.requestBody?.content?.["application/json"]?.schema?.$ref;
}

function responseRef(
  spec: ReturnType<typeof generate>["spec"],
  path: string,
  method: string,
  status: string,
) {
  const operation = (spec.paths?.[path] as Record<string, any>)?.[method];
  return operation?.responses?.[status]?.content?.["application/json"]?.schema?.$ref;
}

describe("Zod request (input) vs response (output) semantics", () => {
  it("does not require a request body field that has a default", () => {
    const { project, spec } = generate();

    try {
      const schemas = spec.components?.schemas ?? {};
      expect(bodyRef(spec, "/tasks", "post")).toBe("#/components/schemas/CreateTaskBodySchema");
      expect(schemas.CreateTaskBodySchema?.required).toEqual(["title"]);
      expect(schemas.CreateTaskBodySchema?.properties?.status).toMatchObject({ default: "open" });
    } finally {
      project.cleanup();
    }
  });

  it("requires a defaulted field in a response, including .optional().default()", () => {
    const { project, spec } = generate();

    try {
      const schemas = spec.components?.schemas ?? {};
      // Names follow the schema, not its uses: the output shape is always `<Name>Output`
      // when it differs from the input shape, even for a schema only used in responses.
      expect(responseRef(spec, "/tasks", "post", "201")).toBe(
        "#/components/schemas/TaskSchemaOutput",
      );
      expect(schemas.TaskSchemaOutput?.required).toEqual(["id", "title", "status", "archived"]);
      expect(schemas.TaskSchema?.required).toEqual(["id", "title"]);
    } finally {
      project.cleanup();
    }
  });

  it("splits a schema used as body and response into an input and an Output component", () => {
    const { project, spec } = generate();

    try {
      const schemas = spec.components?.schemas ?? {};
      expect(bodyRef(spec, "/settings", "put")).toBe("#/components/schemas/SettingsSchema");
      expect(responseRef(spec, "/settings", "put", "200")).toBe(
        "#/components/schemas/SettingsSchemaOutput",
      );
      expect(responseRef(spec, "/settings", "get", "200")).toBe(
        "#/components/schemas/SettingsSchemaOutput",
      );

      expect(schemas.SettingsSchema?.required).toEqual(["locale", "notifications", "retention"]);
      expect(schemas.SettingsSchema?.properties?.notifications).toEqual({
        $ref: "#/components/schemas/NotificationPrefsSchema",
      });
      expect(schemas.NotificationPrefsSchema?.required).toBeUndefined();

      expect(schemas.SettingsSchemaOutput?.required).toEqual([
        "theme",
        "pageSize",
        "locale",
        "notifications",
        "retention",
      ]);
      expect(schemas.SettingsSchemaOutput?.properties?.notifications).toEqual({
        $ref: "#/components/schemas/NotificationPrefsSchemaOutput",
      });
      expect(schemas.NotificationPrefsSchemaOutput?.required).toEqual(["email"]);
    } finally {
      project.cleanup();
    }
  });

  it("types a piped field by what the request sends and what the response returns", () => {
    const { project, spec } = generate();

    try {
      const schemas = spec.components?.schemas ?? {};
      expect(schemas.SettingsSchema?.properties?.retention).toEqual({ type: "string" });
      expect(schemas.SettingsSchemaOutput?.properties?.retention).toEqual({ type: "number" });
    } finally {
      project.cleanup();
    }
  });

  it("keeps one component when input and output are the same", () => {
    const { project, spec } = generate();

    try {
      const schemas = spec.components?.schemas ?? {};
      expect(responseRef(spec, "/settings", "put", "400")).toBe(
        "#/components/schemas/SettingsErrorSchema",
      );
      expect(schemas.SettingsErrorSchemaOutput).toBeUndefined();
    } finally {
      project.cleanup();
    }
  });
});

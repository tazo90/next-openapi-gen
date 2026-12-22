import * as t from "@babel/types";
import { describe, expect, it } from "vitest";

import {
  createFormDataSchema,
  createMultipartEncoding,
  createTypeReferenceFromString,
  detectContentType,
  extractKeysFromLiteralType,
  getExampleForParam,
  getPropertyKeyName,
  getPropertyOptions,
  getSchemaProcessorErrorMessage,
  isDateNode,
  isDateObject,
  isDateString,
  mergePropertyOptions,
  normalizeSchemaDirs,
  normalizeSchemaTypes,
  parseGenericTypeString,
  splitGenericTypeArguments,
  toSchemaComponentName,
} from "@workspace/openapi-core/schema/typescript/helpers.js";

describe("TypeScript schema helpers", () => {
  it("promotes number to integer for int32 and int64 formats only", () => {
    expect(mergePropertyOptions({ type: "number" }, { format: "int32" })).toEqual({
      type: "integer",
      format: "int32",
    });
    expect(mergePropertyOptions({ type: "number" }, { format: "int64" })).toEqual({
      type: "integer",
      format: "int64",
    });
    expect(mergePropertyOptions({ type: "number" }, { format: "double" })).toEqual({
      type: "number",
      format: "double",
    });
    expect(mergePropertyOptions({ type: "string" }, { format: "int32" })).toEqual({
      type: "string",
      format: "int32",
    });
  });

  it("parses and reconstructs generic type strings", () => {
    expect(normalizeSchemaTypes("typescript")).toEqual(["typescript"]);
    expect(normalizeSchemaDirs("./src")).toEqual(["./src"]);
    expect(getSchemaProcessorErrorMessage("boom")).toBe("boom");
    expect(splitGenericTypeArguments("User, Paginated<Post>, Result<Comment[]>")).toEqual([
      "User",
      "Paginated<Post>",
      "Result<Comment[]>",
    ]);
    expect(parseGenericTypeString("Envelope<User, Result<Post>>")).toEqual({
      baseTypeName: "Envelope",
      typeArguments: ["User", "Result<Post>"],
    });
    expect(parseGenericTypeString("<User>")).toBeNull();
    expect(parseGenericTypeString("User")).toBeNull();
    expect(createTypeReferenceFromString("Envelope<User>").typeParameters.params).toHaveLength(1);
    expect(createTypeReferenceFromString("Broken<").typeName.name).toBe("Broken<");
  });

  it("extracts property metadata and literal key names", () => {
    const property = t.tsPropertySignature(
      t.identifier("label"),
      t.tsTypeAnnotation(t.tsStringKeyword()),
    );
    property.optional = true;
    // JSDoc comments precede their property (leading), not follow it (trailing).
    property.leadingComments = [{ type: "CommentLine", value: " display name" }] as never;

    expect(getPropertyOptions(property)).toEqual({
      // Optional means "may be absent", not "may be null".
      description: "display name",
    });
    expect(extractKeysFromLiteralType(t.tsNumberKeyword())).toEqual([]);
    expect(extractKeysFromLiteralType(t.tsLiteralType(t.stringLiteral("slug")))).toEqual(["slug"]);
    expect(
      extractKeysFromLiteralType(
        t.tsUnionType([
          t.tsLiteralType(t.stringLiteral("a")),
          t.tsLiteralType(t.stringLiteral("b")),
          t.tsLiteralType(t.numericLiteral(1)),
        ]),
      ),
    ).toEqual(["a", "b"]);
  });

  it("parses @example and @format JSDoc tags from property leading comments", () => {
    const makeProperty = (commentValue: string, commentType = "CommentBlock") => {
      const prop = t.tsPropertySignature(
        t.identifier("x"),
        t.tsTypeAnnotation(t.tsStringKeyword()),
      );
      prop.leadingComments = [{ type: commentType, value: commentValue }] as never;
      return prop;
    };

    // /** @example "alive" */ → example only, no description
    expect(getPropertyOptions(makeProperty('* @example "alive" '))).toEqual({
      example: "alive",
    });

    // /** @format date-time @example "2025-11-26T22:00:00.000Z" */
    expect(
      getPropertyOptions(makeProperty('* @format date-time @example "2025-11-26T22:00:00.000Z" ')),
    ).toEqual({
      format: "date-time",
      example: "2025-11-26T22:00:00.000Z",
    });

    // /** Process uptime in seconds @example 123.45 */ → description + numeric example
    expect(
      getPropertyOptions(makeProperty("* Process uptime in seconds @example 123.45 ")),
    ).toEqual({
      description: "Process uptime in seconds",
      example: 123.45,
    });

    // No comment → empty options (except nullable for body)
    const bare = t.tsPropertySignature(t.identifier("y"), t.tsTypeAnnotation(t.tsStringKeyword()));
    expect(getPropertyOptions(bare)).toEqual({});
  });

  it("falls back to trailing comments when no leading comment is attached", () => {
    // Backward compatibility: `name: string; // description` keeps working.
    const trailingOnly = t.tsPropertySignature(
      t.identifier("email"),
      t.tsTypeAnnotation(t.tsStringKeyword()),
    );
    trailingOnly.trailingComments = [{ type: "CommentLine", value: " user email" }] as never;
    expect(getPropertyOptions(trailingOnly)).toEqual({
      description: "user email",
    });

    // CommentBlock (JSDoc) leading wins over trailing inline comment.
    // In real Babel ASTs a JSDoc block above a property appears as CommentBlock in
    // leadingComments, while the trailing slot holds the *next* property's JSDoc.
    const both = t.tsPropertySignature(
      t.identifier("token"),
      t.tsTypeAnnotation(t.tsStringKeyword()),
    );
    both.leadingComments = [{ type: "CommentBlock", value: "* auth token" }] as never;
    both.trailingComments = [{ type: "CommentLine", value: " ignored" }] as never;
    expect(getPropertyOptions(both)).toEqual({
      description: "auth token",
    });

    // CommentLine in leadingComments is treated as a Babel duplicate of the previous
    // property's trailing inline comment and is therefore ignored when trailingComments
    // is also present — the trailing comment (current property's own inline doc) wins.
    const lineLeadingPlusTailing = t.tsPropertySignature(
      t.identifier("name"),
      t.tsTypeAnnotation(t.tsStringKeyword()),
    );
    lineLeadingPlusTailing.leadingComments = [
      { type: "CommentLine", value: " prev prop comment (Babel duplicate)" },
    ] as never;
    lineLeadingPlusTailing.trailingComments = [
      { type: "CommentLine", value: " real description" },
    ] as never;
    expect(getPropertyOptions(lineLeadingPlusTailing)).toEqual({
      description: "real description",
    });

    // Trailing comments parse @example and @format just like leading ones.
    const trailingWithTags = t.tsPropertySignature(
      t.identifier("uptime"),
      t.tsTypeAnnotation(t.tsNumberKeyword()),
    );
    trailingWithTags.trailingComments = [
      { type: "CommentLine", value: " Process uptime in seconds @example 123.45" },
    ] as never;
    expect(getPropertyOptions(trailingWithTags)).toEqual({
      description: "Process uptime in seconds",
      example: 123.45,
    });
  });

  it("ignores a trailing comment that starts below the property", () => {
    // `value: string;\n/** Next property's doc */` — Babel attaches the JSDoc as
    // `value`'s trailing comment too, but it documents the next property.
    const loc = (line: number) => ({ start: { line }, end: { line } });
    const value = t.tsPropertySignature(
      t.identifier("value"),
      t.tsTypeAnnotation(t.tsStringKeyword()),
    );
    value.loc = loc(2) as never;
    value.trailingComments = [
      { type: "CommentBlock", value: "* Next property's doc ", loc: loc(3) },
    ] as never;
    expect(getPropertyOptions(value)).toEqual({});

    const inline = t.tsPropertySignature(
      t.identifier("status"),
      t.tsTypeAnnotation(t.tsStringKeyword()),
    );
    inline.loc = loc(2) as never;
    inline.trailingComments = [
      { type: "CommentLine", value: " lifecycle status", loc: loc(2) },
    ] as never;
    expect(getPropertyOptions(inline)).toEqual({ description: "lifecycle status" });
  });

  it("renders inline {@link} tags in a property comment as text", () => {
    const withComment = (value: string) => {
      const prop = t.tsPropertySignature(
        t.identifier("x"),
        t.tsTypeAnnotation(t.tsStringKeyword()),
      );
      prop.leadingComments = [{ type: "CommentBlock", value }] as never;
      return getPropertyOptions(prop);
    };

    expect(withComment("* The fill, if any (see {@link ActiveFill}). ")).toEqual({
      description: "The fill, if any (see `ActiveFill`).",
    });
    expect(withComment("* Read {@linkcode Docs | the docs} first @example 1 ")).toEqual({
      description: "Read the docs first",
      example: 1,
    });
    expect(
      withComment(
        "* See {@link https://example.com/a | the guide} or {@link https://example.com/b}. ",
      ),
    ).toEqual({
      description: "See [the guide](https://example.com/a) or <https://example.com/b>.",
    });
  });

  it("derives a parameter example that the parameter's schema accepts", () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";

    // A known string format wins over the name-based guess.
    expect(getExampleForParam("organizationId", { type: "string", format: "uuid" })).toBe(uuid);
    expect(getExampleForParam("from", { type: "string", format: "date" })).toBe("2023-01-01");
    expect(getExampleForParam("since", { type: "string", format: "date-time" })).toBe(
      "2023-01-01T00:00:00Z",
    );
    expect(getExampleForParam("contact", { type: "string", format: "email" })).toBe(
      "user@example.com",
    );
    expect(getExampleForParam("redirect", { type: "string", format: "uri" })).toBe(
      "https://example.com",
    );
    // A format the generator cannot check, or an encoded string, gets no example.
    expect(getExampleForParam("token", { type: "string", format: "jwt" })).toBeUndefined();
    expect(getExampleForParam("data", { type: "string", contentEncoding: "base64" })).toBe(
      undefined,
    );

    // Length and pattern constraints reject a guess instead of documenting it.
    expect(getExampleForParam("q", { type: "string", minLength: 10 })).toBeUndefined();
    expect(getExampleForParam("code", { type: "string", maxLength: 3 })).toBeUndefined();
    expect(getExampleForParam("code", { type: "string", pattern: "^[A-Z]{3}$" })).toBeUndefined();
    expect(getExampleForParam("ref", { type: "string", pattern: "^[a-z]+$" })).toBe("example");
    expect(getExampleForParam("ref", { type: "string", pattern: "(" })).toBeUndefined();
    // A numeric string, such as a query value parsed from z.string().regex(/^\d+$/), gets "1"
    // when the name-based guess does not fit.
    expect(getExampleForParam("limit", { type: "string", pattern: "^\\d+$" })).toBe("1");

    // Numbers stay inside their bounds and are integers when the type says so.
    expect(getExampleForParam("limit", { type: "integer", minimum: 5, maximum: 100 })).toBe(5);
    expect(getExampleForParam("userId", { type: "integer", maximum: 50 })).toBe(1);
    expect(getExampleForParam("offset", { type: "integer", minimum: 0, maximum: 0 })).toBe(0);
    expect(getExampleForParam("ratio", { type: "number", exclusiveMinimum: 1 })).toBe(2);
    expect(
      getExampleForParam("ratio", { type: "number", minimum: 1, exclusiveMinimum: true }),
    ).toBe(2);
    expect(getExampleForParam("step", { type: "integer", multipleOf: 5 })).toBe(5);
    expect(getExampleForParam("count", { type: "integer", minimum: 0.5, maximum: 0.9 })).toBe(
      undefined,
    );

    // Arrays and nullable or composed schemas use their member schema.
    expect(
      getExampleForParam("ids", { type: "array", items: { type: "string", format: "uuid" } }),
    ).toEqual([uuid]);
    expect(
      getExampleForParam("ids", { type: "array", items: { type: "string" }, minItems: 2 }),
    ).toBe(undefined);
    expect(
      getExampleForParam("status", {
        anyOf: [{ type: "string", enum: ["open"] }, { type: "null" }],
      }),
    ).toBe("open");
    expect(getExampleForParam("status", { type: ["string", "null"], enum: [null, "open"] })).toBe(
      "open",
    );
    expect(getExampleForParam("value", { oneOf: [{ type: "string" }, { type: "number" }] })).toBe(
      undefined,
    );
    expect(getExampleForParam("filter", { type: "object", properties: {} })).toBeUndefined();
    expect(getExampleForParam("filter", { properties: {} })).toBeUndefined();
    expect(getExampleForParam("version", { const: 2 })).toBe(2);

    // A $ref resolves through the resolver, and gives no example without one.
    const ref = { $ref: "#/components/schemas/idSchema" };
    expect(getExampleForParam("id", ref)).toBeUndefined();
    expect(
      getExampleForParam("id", ref, (target) =>
        target === ref.$ref ? { type: "string", format: "uuid" } : undefined,
      ),
    ).toBe(uuid);
  });

  it("detects dates, examples, content types, and form-data conversion", () => {
    expect(isDateString(t.stringLiteral("2026-03-27T10:00:00Z"))).toBe(true);
    expect(isDateObject(t.newExpression(t.identifier("Date"), []))).toBe(true);
    expect(isDateNode(t.stringLiteral("not-a-date"))).toBe(false);

    expect(getExampleForParam("id", "string")).toBe("123");
    expect(getExampleForParam("organizationId", { type: "string", format: "uuid" })).toBe(
      "123e4567-e89b-12d3-a456-426614174000",
    );
    expect(getExampleForParam("count", "integer")).toBe(1);
    expect(getExampleForParam("count", "number")).toBe(1);
    expect(getExampleForParam("enabled", "boolean")).toBe(true);
    expect(getExampleForParam("date")).toBe("2023-01-01");
    expect(getExampleForParam("role")).toBe("admin");
    // A type the generator cannot produce a value for gets no example.
    expect(getExampleForParam("custom", "other")).toBeUndefined();

    // A synthesized example must be a member of the schema's own enum.
    expect(getExampleForParam("status", { type: "string", enum: ["active", "archived"] })).toBe(
      "active",
    );
    // Enumerated values win over the name-based heuristics above.
    expect(getExampleForParam("id", { type: "string", enum: ["first", "second"] })).toBe("first");
    expect(getExampleForParam("page", { type: "number", enum: [10, 20] })).toBe(10);
    expect(
      getExampleForParam("organizationId", {
        type: "string",
        format: "uuid",
        enum: ["11111111-1111-1111-1111-111111111111"],
      }),
    ).toBe("11111111-1111-1111-1111-111111111111");
    // An empty enum carries no usable value, so the heuristics still apply.
    expect(getExampleForParam("custom", { type: "string", enum: [] })).toBe("example");
    expect(splitGenericTypeArguments("User,")).toEqual(["User"]);
    expect(getExampleForParam("username")).toBe("johndoe");
    expect(getExampleForParam("email")).toBe("user@example.com");
    expect(getExampleForParam("name")).toBe("name");
    // The default schema is a string, so the page guess is a string too.
    expect(getExampleForParam("page")).toBe("1");
    expect(getExampleForParam("custom", { type: [] })).toBe("example");
    expect(getExampleForParam("custom", { type: ["null"] })).toBeUndefined();
    expect(getExampleForParam("custom", { type: ["number", "null"] })).toBe(1);
    expect(createFormDataSchema({ type: "object", properties: {} })).toEqual({
      type: "object",
      properties: {},
    });
    expect(
      createFormDataSchema({
        type: "object",
        properties: {
          avatar: { type: "object", description: "user file" },
        },
      }).properties?.avatar,
    ).toMatchObject({ type: "string", contentMediaType: "application/octet-stream" });
    expect(createMultipartEncoding(undefined)).toBeUndefined();
    expect(createMultipartEncoding({ type: "object" })).toBeUndefined();
    expect(
      createMultipartEncoding({
        type: "object",
        properties: {
          photo: { type: "string", format: "binary" },
          tags: { type: "array", items: { type: "string", format: "binary" } },
          nested: { type: "object", properties: { file: { type: "string" } } },
        },
      }),
    ).toBeTruthy();
    expect(detectContentType("UserBody", "text/plain")).toBe("text/plain");
    expect(detectContentType("MultipartFormData")).toBe("multipart/form-data");
    expect(detectContentType("UserBody")).toBe("application/json");

    expect(createFormDataSchema({ type: "object" })).toEqual({ type: "object" });
    expect(
      createFormDataSchema({
        type: "object",
        properties: {
          avatarFile: {
            type: "object",
            description: "profile file",
          },
          note: {
            type: "string",
          },
        },
      }),
    ).toEqual({
      type: "object",
      properties: {
        avatarFile: {
          type: "string",
          contentMediaType: "application/octet-stream",
          description: "profile file",
        },
        note: {
          type: "string",
        },
      },
    });

    expect(
      createMultipartEncoding({
        type: "object",
        properties: {
          images: {
            type: "array",
            items: {
              type: "string",
              format: "binary",
              "x-contentMediaTypes": ["image/png", "image/jpeg"],
            },
          },
        },
      }),
    ).toEqual({
      images: {
        contentType: "image/png, image/jpeg",
      },
    });
  });

  it("reads identifier, string-literal and numeric member keys", () => {
    const member = (key: t.Expression, computed = false) => ({ key, computed });

    expect(getPropertyKeyName(member(t.identifier("id")))).toBe("id");
    expect(getPropertyKeyName(member(t.stringLiteral("x-api-key")))).toBe("x-api-key");
    expect(getPropertyKeyName(member(t.numericLiteral(1)))).toBe("1");
    expect(getPropertyKeyName(member(t.identifier("key"), true))).toBeNull();
    expect(getPropertyKeyName({})).toBeNull();
    expect(getPropertyKeyName(member(t.bigIntLiteral("1")))).toBeNull();
  });

  it("turns type expressions into valid component keys", () => {
    expect(toSchemaComponentName("User")).toBe("User");
    expect(toSchemaComponentName("Page<TUser>")).toBe("Page_TUser_");
    expect(toSchemaComponentName("Page<User[]>")).toBe("Page_UserArray_");
    expect(toSchemaComponentName("Map<string, Page<A>>")).toBe("Map_string_Page_A__");
  });
});

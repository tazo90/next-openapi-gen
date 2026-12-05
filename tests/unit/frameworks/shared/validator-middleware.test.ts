import * as t from "@babel/types";
import { describe, expect, it } from "vitest";

import {
  applyValidatorMiddlewareSchemas,
  collectValidatorMiddlewareSchemas,
} from "@workspace/openapi-core/frameworks/shared/validator-middleware.js";
import { parseTypeScriptFile } from "@workspace/openapi-core/shared/parse-typescript.js";

function parseCall(source: string): t.CallExpression {
  const statement = parseTypeScriptFile(source).program.body[0];
  if (!t.isExpressionStatement(statement) || !t.isCallExpression(statement.expression)) {
    throw new Error("Expected a call expression statement");
  }

  return statement.expression;
}

describe("collectValidatorMiddlewareSchemas", () => {
  it("reads zValidator-style middleware for every request target", () => {
    expect(
      collectValidatorMiddlewareSchemas(
        parseCall(`app.post(
          "/x",
          zValidator("json", schemas.CreatePost),
          vValidator("query", ListQuery),
          hono.sValidator("param", Params),
          tbValidator("header", Headers),
          (c) => c.json({}),
        );`),
      ),
    ).toEqual({
      body: "CreatePost",
      bodyContentType: undefined,
      query: "ListQuery",
      pathParams: "Params",
      headers: "Headers",
    });
  });

  it("reads schemas from validator callbacks that parse the value", () => {
    expect(
      collectValidatorMiddlewareSchemas(
        parseCall(`app.post(
          "/x",
          validator("form", async (value) => { return await Upload.parseAsync(value); }),
          validator("query", function (value) { return Query.safeParse(value); }),
          (c) => c.json({}),
        );`),
      ),
    ).toEqual({ body: "Upload", bodyContentType: "multipart/form-data", query: "Query" });
  });

  it("ignores other middleware, unknown targets, and schemas it cannot name", () => {
    expect(
      collectValidatorMiddlewareSchemas(
        parseCall(`app.post(
          "/x",
          cors(),
          zValidator("cookie", Cookies),
          zValidator(target, Body),
          zValidator("json"),
          zValidator("json", schemas["Body"]),
          validator("json", (value) => value),
          validator("json", () => { log(); }),
          getValidator()("json", Body),
          (c) => c.json({}),
        );`),
      ),
    ).toEqual({});
  });
});

describe("applyValidatorMiddlewareSchemas", () => {
  const schemas = {
    body: "Upload",
    bodyContentType: "multipart/form-data",
    query: "Query",
    pathParams: "Params",
    headers: "Headers",
  };

  it("overrides handler inference but keeps explicit annotations", () => {
    expect(
      applyValidatorMiddlewareSchemas({ inferredBodyType: "FromHandler" }, schemas),
    ).toMatchObject({
      inferredBodyType: "Upload",
      contentType: "multipart/form-data",
      inferredQueryParamsType: "Query",
      inferredPathParamsType: "Params",
      headerType: "Headers",
    });

    expect(
      applyValidatorMiddlewareSchemas(
        {
          bodyType: "Body",
          paramsType: "QueryDoc",
          pathParamsType: "ParamsDoc",
          headerType: "HeadersDoc",
        },
        schemas,
      ),
    ).toEqual({
      bodyType: "Body",
      paramsType: "QueryDoc",
      pathParamsType: "ParamsDoc",
      headerType: "HeadersDoc",
    });

    expect(
      applyValidatorMiddlewareSchemas(
        { contentType: "application/x-www-form-urlencoded" },
        schemas,
      ),
    ).toMatchObject({
      inferredBodyType: "Upload",
      contentType: "application/x-www-form-urlencoded",
    });
  });
});

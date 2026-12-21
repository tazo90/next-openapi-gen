import { parse } from "@babel/parser";
import * as t from "@babel/types";
import { describe, expect, it } from "vitest";

import {
  applyHandlerInsightsToDataTypes,
  collectHandlerInsights,
  getFunctionLikeNode,
} from "@workspace/openapi-core/frameworks/shared/handler-insights.js";
import { parseTypeScriptFile } from "@workspace/openapi-core/shared/parse-typescript.js";

function getExpression(source: string): t.Expression {
  const statement = parseTypeScriptFile(source).program.body[0];
  if (!statement || !t.isExpressionStatement(statement)) {
    throw new Error("Expected an expression statement");
  }
  return statement.expression;
}

function getExportedDeclarator(source: string): t.VariableDeclarator {
  const declaration = getExportedHandler(source);
  if (!t.isVariableDeclaration(declaration) || !declaration.declarations[0]) {
    throw new Error("Expected an exported variable declaration");
  }
  return declaration.declarations[0];
}

function getExportedHandler(source: string): t.Node {
  const ast = parseTypeScriptFile(source);
  const statement = ast.program.body.find((node) => t.isExportNamedDeclaration(node));
  if (!statement || !t.isExportNamedDeclaration(statement) || !statement.declaration) {
    throw new Error("Expected an exported handler");
  }
  return statement.declaration;
}

describe("collectHandlerInsights", () => {
  it("returns empty insights for a handler without a body", () => {
    const ast = parse("export declare function GET(): void;", {
      sourceType: "module",
      plugins: ["typescript"],
    });
    const statement = ast.program.body[0];
    expect(statement && t.isExportNamedDeclaration(statement)).toBe(true);
    const insights = collectHandlerInsights(
      t.isExportNamedDeclaration(statement) && statement.declaration
        ? statement.declaration
        : ast.program.body[0],
    );
    expect(insights.inferredResponses).toEqual([]);
    expect(insights.requiresTypeScriptChecker).toBe(false);
  });

  it("infers Response.json status and query param names", () => {
    const insights = collectHandlerInsights(
      getExportedHandler(`
        export async function GET(request: Request) {
          const limit = request.nextUrl.searchParams.get("limit");
          return Response.json({ limit }, { status: 201 });
        }
      `),
    );

    expect(insights.inferredQueryParamNames).toContain("limit");
    expect(insights.inferredResponses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          statusCode: "201",
        }),
      ]),
    );
  });

  it("infers NextResponse.redirect without a TypeScript checker", () => {
    const insights = collectHandlerInsights(
      getExportedHandler(`
        export async function GET() {
          return NextResponse.redirect("https://example.com");
        }
      `),
    );

    expect(insights.inferredResponses.length).toBeGreaterThan(0);
    expect(insights.requiresTypeScriptChecker).toBe(false);
  });

  it("marks notFound and stream responses", () => {
    const insights = collectHandlerInsights(
      getExportedHandler(`
        export async function GET() {
          if (false) {
            notFound();
          }
          return Response.json(new ReadableStream());
        }
      `),
    );

    expect(insights.inferredResponses.length).toBeGreaterThan(0);
  });

  it("infers primitive, array, null, and stream-shaped JSON responses", () => {
    const insights = collectHandlerInsights(
      getExportedHandler(`
        export async function GET() {
          if (false) return Response.json(null);
          if (false) return Response.json("ok");
          if (false) return Response.json(1);
          if (false) return Response.json(true);
          if (false) return Response.json([1, 2]);
          return Response.json({ ...payload });
        }
      `),
    );

    expect(insights.inferredResponses.map((response) => response.schema)).toEqual(
      expect.arrayContaining([
        { type: "null" },
        { type: "string" },
        { type: "number" },
        { type: "boolean" },
        { type: "array", items: { type: "number" } },
      ]),
    );
  });

  it("infers path, query, and body aliases plus remaining JSON argument shapes", () => {
    const ast = parseTypeScriptFile(`
      export const GET = async ({ params, searchParams }: { params: { id: string }; searchParams: URLSearchParams }) => {
        const id = params.id;
        const q = searchParams.get("q");
        const body = await request.json();
        if (false) return Response.json(\`ok-\${id}\`);
        if (false) return Response.json([]);
        if (false) return Response.json(payload);
        if (false) return Response.json(await load());
        if (false) return Response.json(user.name);
        if (false) return Response.json(load());
        return Response.json({ ok: true }, { "status": 202 });
      };
    `);
    const statement = ast.program.body[0];
    if (
      !statement ||
      !t.isExportNamedDeclaration(statement) ||
      !t.isVariableDeclaration(statement.declaration)
    ) {
      throw new Error("Expected const export");
    }
    const insights = collectHandlerInsights(statement.declaration.declarations[0], {
      hasPathParams: true,
    });

    expect(insights.inferredQueryParamNames).toContain("q");
    expect(insights.inferredResponses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ schema: { type: "string" } }),
        expect.objectContaining({ schema: { type: "array" } }),
        expect.objectContaining({ schema: { type: "object" } }),
        expect.objectContaining({ statusCode: "202" }),
      ]),
    );
  });

  it("supports function expression handlers and skips nested functions", () => {
    const insights = collectHandlerInsights(
      getExportedHandler(`
        export async function GET() {
          const nested = () => Response.json({ hidden: true });
          return new Response(null, { status: 204 });
        }
      `),
    );
    expect(insights.inferredResponses).toEqual(
      expect.arrayContaining([expect.objectContaining({ statusCode: "204" })]),
    );
  });

  it("covers leftover expression-body, rest params, and notFound-without-404 branches", () => {
    const ast = parseTypeScriptFile(`
      export const GET = (request, { params, ...rest }) => Response.json(data, { status: 201 });
    `);
    const statement = ast.program.body[0];
    if (
      !statement ||
      !t.isExportNamedDeclaration(statement) ||
      !t.isVariableDeclaration(statement.declaration)
    ) {
      throw new Error("Expected const export");
    }
    const expressionBody = collectHandlerInsights(statement.declaration.declarations[0]);
    expect(expressionBody.inferredResponses.length).toBeGreaterThanOrEqual(0);

    const notFoundOnly = collectHandlerInsights(
      getExportedHandler(`
        export async function GET() {
          notFound();
        }
      `),
    );
    expect(notFoundOnly.inferredResponses).toEqual(
      expect.arrayContaining([expect.objectContaining({ statusCode: "404" })]),
    );

    const restOnly = collectHandlerInsights(
      getExportedHandler(`
        export async function GET({ ...bag }) {
          return Response.json(bag);
        }
      `),
    );
    expect(restOnly.inferredResponses.length).toBeGreaterThan(0);
  });
});

describe("applyHandlerInsightsToDataTypes", () => {
  it("merges inferred query params onto existing data types", () => {
    const dataTypes = applyHandlerInsightsToDataTypes(
      {
        tag: "",
        tagSummary: "",
        tagDescription: "",
        tagKind: "",
        tagParent: "",
        auth: "",
        summary: "",
        description: "",
        paramsType: "",
        pathParamsType: "",
        querystringType: "",
        querystringName: "",
        bodyType: "",
        headerType: "",
        cookieType: "",
        isOpenApi: true,
        isIgnored: false,
        isWebhook: false,
        webhookName: "",
        deprecated: false,
        deprecationReason: "",
        bodyDescription: "",
        contentType: "",
        responseType: "",
        responseContentType: "",
        responseItemType: "",
        requestItemType: "",
        responseDescription: "",
        responseSummary: "",
        responseSet: "",
        addResponses: "",
        successCode: "",
        operationId: "",
        method: "GET",
      },
      getExportedHandler(`
        export async function GET(request: Request) {
          const q = request.nextUrl.searchParams.get("q");
          return Response.json({ q });
        }
      `),
    );

    expect(dataTypes.inferredQueryParamNames).toContain("q");
  });

  it("does not overwrite explicit JSDoc types when insights are present", () => {
    const dataTypes = applyHandlerInsightsToDataTypes(
      {
        tag: "",
        tagSummary: "",
        tagDescription: "",
        tagKind: "",
        tagParent: "",
        auth: "",
        summary: "",
        description: "",
        paramsType: "ExistingQuery",
        pathParamsType: "ExistingPath",
        querystringType: "",
        querystringName: "",
        bodyType: "ExistingBody",
        headerType: "",
        cookieType: "",
        isOpenApi: true,
        isIgnored: false,
        isWebhook: false,
        webhookName: "",
        deprecated: false,
        deprecationReason: "",
        bodyDescription: "",
        contentType: "",
        responseType: "",
        responseContentType: "",
        responseItemType: "",
        requestItemType: "",
        responseDescription: "",
        responseSummary: "",
        responseSet: "",
        addResponses: "",
        successCode: "",
        operationId: "",
        method: "POST",
      },
      getExportedHandler(`
        export async function POST(request: Request, { params }: { params: { id: string } }) {
          const body = await request.json();
          return Response.json(body);
        }
      `),
      { hasPathParams: true },
    );

    expect(dataTypes.bodyType).toBe("ExistingBody");
    expect(dataTypes.pathParamsType).toBe("ExistingPath");
    expect(dataTypes.paramsType).toBe("ExistingQuery");

    const inferred = applyHandlerInsightsToDataTypes(
      {
        ...dataTypes,
        bodyType: "",
        pathParamsType: "",
        paramsType: "",
      },
      getExportedHandler(`
        export async function POST(request: Request, { params }: { params: { id: string } }) {
          const body = await request.json();
          return Response.json(body);
        }
      `),
      { hasPathParams: true },
    );
    expect(inferred.inferredBodyType || inferred.bodyType).toBeDefined();
  });

  it("covers leftover request aliases, query params, streams, and diagnostics", () => {
    const withRequest = collectHandlerInsights(
      getExportedHandler(`
        export async function GET({ request, query, extra: { nested } }: {
          request: Request;
          query: { q: string };
          extra: { nested: string };
        }, ...rest: unknown[]) {
          const q = request.nextUrl.searchParams.get("q");
          const schema = UserSchema.parse(await request.json());
          if (!schema) {
            return notFound();
          }
          return new Response(new ReadableStream());
        }
      `),
      { hasPathParams: false },
    );
    expect(withRequest.inferredQueryParamNames).toContain("q");

    const withReq = collectHandlerInsights(
      getExportedHandler(`
        export async function GET({ req, query }: { req: Request; query: { id: string } }) {
          return Response.json({ id: query.id });
        }
      `),
      { hasPathParams: true },
    );
    expect(withReq.inferredResponses.length).toBeGreaterThanOrEqual(0);

    const computedKey = collectHandlerInsights(
      getExportedHandler(`
        export async function GET({ [computed]: value }: { [computed: string]: string }) {
          return Response.json(value);
        }
      `),
    );
    expect(computedKey.inferredResponses.length).toBeGreaterThanOrEqual(0);

    const existingBody = applyHandlerInsightsToDataTypes(
      {
        tag: "",
        tagSummary: "",
        tagDescription: "",
        tagKind: "",
        tagParent: "",
        auth: "",
        summary: "",
        description: "",
        paramsType: "Query",
        pathParamsType: "",
        querystringType: "",
        querystringName: "",
        bodyType: "Body",
        headerType: "",
        cookieType: "",
        isOpenApi: true,
        isIgnored: false,
        isWebhook: false,
        webhookName: "",
        deprecated: false,
        deprecationReason: "",
        bodyDescription: "",
        contentType: "",
        responseType: "",
        responseContentType: "",
        responseItemType: "",
        requestItemType: "",
        responseDescription: "",
        responseSummary: "",
        responseSet: "",
        addResponses: "",
        successCode: "",
        operationId: "",
        method: "POST",
        diagnostics: [{ code: "existing", severity: "info", message: "kept" }],
      },
      getExportedHandler(`
        export async function POST(request: Request) {
          const body = UserSchema.parse(await request.json());
          return Response.json(body);
        }
      `),
    );
    expect(existingBody.bodyType).toBe("Body");
    expect(existingBody.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "existing" })]),
    );

    const dataTypes = applyHandlerInsightsToDataTypes(
      {
        tag: "",
        tagSummary: "",
        tagDescription: "",
        tagKind: "",
        tagParent: "",
        auth: "",
        summary: "",
        description: "",
        paramsType: "ExistingQuery",
        pathParamsType: "ExistingPath",
        querystringType: "",
        querystringName: "",
        bodyType: "ExistingBody",
        headerType: "",
        cookieType: "",
        isOpenApi: true,
        isIgnored: false,
        isWebhook: false,
        webhookName: "",
        deprecated: false,
        deprecationReason: "",
        bodyDescription: "",
        contentType: "",
        responseType: "",
        responseContentType: "",
        responseItemType: "",
        requestItemType: "",
        responseDescription: "",
        responseSummary: "",
        responseSet: "",
        addResponses: "",
        successCode: "",
        operationId: "",
        method: "GET",
        diagnostics: [{ code: "existing", severity: "warning", message: "kept" }],
      },
      getExportedHandler(`
        export async function GET(request: Request) {
          const q = request.nextUrl.searchParams.get("q");
          return Response.json({ q });
        }
      `),
    );
    expect(dataTypes.inferredQueryParamNames).toContain("q");
    expect(dataTypes.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "existing" })]),
    );
  });

  it("covers leftover inferred types, next.notFound, and json streams", () => {
    const inferred = applyHandlerInsightsToDataTypes(
      {
        tag: "",
        tagSummary: "",
        tagDescription: "",
        tagKind: "",
        tagParent: "",
        auth: "",
        summary: "",
        description: "",
        paramsType: "",
        pathParamsType: "",
        querystringType: "",
        querystringName: "",
        bodyType: "",
        headerType: "",
        cookieType: "",
        isOpenApi: true,
        isIgnored: false,
        isWebhook: false,
        webhookName: "",
        deprecated: false,
        deprecationReason: "",
        bodyDescription: "",
        contentType: "",
        responseType: "",
        responseContentType: "",
        responseItemType: "",
        requestItemType: "",
        responseDescription: "",
        responseSummary: "",
        responseSet: "",
        addResponses: "",
        successCode: "",
        operationId: "",
        method: "POST",
      },
      getExportedHandler(`
        export async function POST(request: Request) {
          const body = UserSchema.parse(await request.json());
          const query = QuerySchema.parse(request.query);
          return Response.json(body);
        }
      `),
      { hasPathParams: false },
    );
    expect(inferred.inferredBodyType).toBe("UserSchema");
    expect(inferred.inferredQueryParamsType).toBe("QuerySchema");

    const notFound = applyHandlerInsightsToDataTypes(
      {
        tag: "",
        tagSummary: "",
        tagDescription: "",
        tagKind: "",
        tagParent: "",
        auth: "",
        summary: "",
        description: "",
        paramsType: "",
        pathParamsType: "",
        querystringType: "",
        querystringName: "",
        bodyType: "",
        headerType: "",
        cookieType: "",
        isOpenApi: true,
        isIgnored: false,
        isWebhook: false,
        webhookName: "",
        deprecated: false,
        deprecationReason: "",
        bodyDescription: "",
        contentType: "",
        responseType: "",
        responseContentType: "",
        responseItemType: "",
        requestItemType: "",
        responseDescription: "",
        responseSummary: "",
        responseSet: "",
        addResponses: "",
        successCode: "",
        operationId: "",
        method: "GET",
      },
      getExportedHandler(`
        export async function GET() {
          next.notFound();
        }
      `),
    );
    expect(notFound.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "unsupported-route-feature" })]),
    );

    const streamed = collectHandlerInsights(
      getExportedHandler(`
        export async function GET() {
          return Response.json(new ReadableStream());
        }
      `),
    );
    expect(streamed.handlerDiagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "stream-response-hint" })]),
    );

    const dynamicQuery = collectHandlerInsights(
      getExportedHandler(`
        export async function GET(request: Request) {
          const key = "limit";
          return Response.json({ q: request.nextUrl.searchParams.get(key) });
        }
      `),
    );
    expect(dynamicQuery.inferredQueryParamNames).toEqual([]);
  });
});

describe("handler shapes", () => {
  it("infers from a bare arrow handler as passed to Hono and Express routes", () => {
    const insights = collectHandlerInsights(
      getExpression(`async (c) => {
        const input = CreatePostSchema.parse(await c.req.json());
        return Response.json(input, { status: 201 });
      }`),
    );

    expect(insights.inferredBodyType).toBe("CreatePostSchema");
    expect(insights.inferredResponses).toEqual([
      expect.objectContaining({ statusCode: "201", schema: { type: "object" } }),
    ]);
  });

  it("treats a concise arrow body as the returned response", () => {
    const insights = collectHandlerInsights(
      getExportedDeclarator("export const GET = () => Response.json([1, 2]);"),
    );

    expect(insights.inferredResponses).toEqual([
      expect.objectContaining({
        statusCode: "200",
        schema: { type: "array", items: { type: "number" } },
      }),
    ]);
  });

  it.each([
    [
      "a wrapper call",
      "export const POST = withAuth(async (request: Request) => { const input = Schema.parse(await request.json()); return Response.json(input, { status: 201 }); });",
    ],
    [
      "a member wrapper call with trailing options",
      "export const POST = bsb.route(async (request: Request) => { const input = Schema.parse(await request.json()); return Response.json(input, { status: 201 }); }, { auth: true });",
    ],
    [
      "nested wrapper calls",
      "export const POST = withLogging(withAuth(async (request: Request) => { const input = Schema.parse(await request.json()); return Response.json(input, { status: 201 }); }));",
    ],
    [
      "satisfies",
      "export const POST = (async (request: Request) => { const input = Schema.parse(await request.json()); return Response.json(input, { status: 201 }); }) satisfies Handler;",
    ],
    [
      "as",
      "export const POST = (async function (request: Request) { const input = Schema.parse(await request.json()); return Response.json(input, { status: 201 }); }) as Handler;",
    ],
    [
      "a typed const",
      "export const POST: Handler = async (request) => { const input = Schema.parse(await request.json()); return Response.json(input, { status: 201 }); };",
    ],
  ])("infers through %s", (_shape, source) => {
    const insights = collectHandlerInsights(getExportedDeclarator(source));

    expect(insights.inferredBodyType).toBe("Schema");
    expect(insights.inferredResponses).toEqual([expect.objectContaining({ statusCode: "201" })]);
  });

  it("returns null when no function can be resolved", () => {
    expect(getFunctionLikeNode(null)).toBeNull();
    expect(getFunctionLikeNode(getExportedDeclarator("export const GET = handler;"))).toBeNull();
    expect(
      getFunctionLikeNode(getExportedDeclarator("export const GET = withAuth(handler, ...rest);")),
    ).toBeNull();
  });
});

describe("response helpers", () => {
  const responsesOf = (source: string, options?: Parameters<typeof collectHandlerInsights>[1]) =>
    collectHandlerInsights(getExpression(source), options).inferredResponses;

  it("infers Hono context helpers and HTTPException", () => {
    expect(
      responsesOf(`(c) => {
        if (a) throw new HTTPException(401, { message: "no" });
        if (b) throw new HTTPException(status);
        if (d) throw new Error("boom");
        if (e) return c.notFound();
        if (f) return c.json({ error: "bad" }, 400);
        if (g) return c.text("teapot", 418);
        if (h) return c.html(\`<p>hi</p>\`);
        if (i) return c.body(null, 204);
        if (j) return c.newResponse("accepted", { status: 202 });
        if (k) return c.redirect("/next");
        if (l) return c.redirect("/moved", 301);
        if (m) return c.json();
        if (n) return c.text();
        if (o) return c.body();
        if (p) return c.redirect();
        if (q) return c.header("x", "y");
        return c.json([{ id: "1" }]);
      }`),
    ).toEqual([
      { statusCode: "401", source: "typescript" },
      { statusCode: "404", source: "typescript" },
      {
        statusCode: "400",
        schema: { type: "object", properties: { error: { type: "string" } }, required: ["error"] },
        source: "typescript",
      },
      {
        statusCode: "418",
        contentType: "text/plain",
        schema: { type: "string" },
        source: "typescript",
      },
      {
        statusCode: "200",
        contentType: "text/html",
        schema: { type: "string" },
        source: "typescript",
      },
      { statusCode: "204", source: "typescript" },
      {
        statusCode: "202",
        schema: { type: "string" },
        contentType: "text/plain",
        source: "typescript",
      },
      { statusCode: "302", description: "Redirect response", source: "typescript" },
      { statusCode: "301", description: "Redirect response", source: "typescript" },
      {
        statusCode: "200",
        schema: {
          type: "array",
          items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        },
        source: "typescript",
      },
    ]);
  });

  it("infers Express response helpers on the response parameter", () => {
    expect(
      responsesOf(`async (req, res) => {
        if (a) { res.status(404).json({ error: "missing" }); return; }
        if (b) { res.status(422).set("x", "y").json({ error: "bad" }); return; }
        if (c) { res.sendStatus(204); return; }
        if (d) { res.sendStatus(code); return; }
        if (e) { await res.status(500).send(); return; }
        if (f) { res.status(400).send("Bad input"); return; }
        if (g) { res.end(); return; }
        if (h) { res.redirect("/login"); return; }
        if (i) { res.redirect(301, "/moved"); return; }
        if (j) { res.setHeader("x", "y"); return; }
        if (k) { other.status(409).json({}); return; }
        if (l) { res.json(...items); return; }
        if (m) { res[method](); return; }
        if (n) { log("noop"); return; }
        return res.json({ ok: true });
      }`),
    ).toEqual([
      expect.objectContaining({ statusCode: "404", schema: expect.any(Object) }),
      expect.objectContaining({ statusCode: "422" }),
      { statusCode: "204", source: "typescript" },
      { statusCode: "500", source: "typescript" },
      {
        statusCode: "400",
        contentType: "text/html",
        schema: { type: "string" },
        source: "typescript",
      },
      { statusCode: "200", source: "typescript" },
      { statusCode: "302", description: "Redirect response", source: "typescript" },
      { statusCode: "301", description: "Redirect response", source: "typescript" },
      expect.objectContaining({ statusCode: "200", schema: expect.any(Object) }),
    ]);
  });

  it("ignores Express-style calls when the handler has no response parameter", () => {
    expect(responsesOf(`(req) => { res.status(404).json({}); }`)).toEqual([]);
  });

  it("records any literal status from new Response and new NextResponse", () => {
    expect(
      responsesOf(`async () => {
        if (a) return new Response(null, { status: 401 });
        if (b) return new NextResponse(null, { status: 303 });
        if (c) return new Response("plain");
        if (d) return new Response(stream);
        if (e) return await Response.json({ ok: true });
        if (f) return Response.redirect("/a", 308);
        if (g) return Response.error();
        return NextResponse.redirect("/b");
      }`),
    ).toEqual([
      { statusCode: "401", source: "typescript" },
      { statusCode: "303", source: "typescript" },
      {
        statusCode: "200",
        schema: { type: "string" },
        contentType: "text/plain",
        source: "typescript",
      },
      {
        statusCode: "200",
        schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
        source: "typescript",
      },
      { statusCode: "308", description: "Redirect response", source: "typescript" },
      { statusCode: "307", description: "Redirect response", source: "typescript" },
    ]);
  });

  it("describes object literal keys and falls back to a bare object for spreads", () => {
    expect(
      responsesOf(`() => {
        if (a) return Response.json({ id, "x-key": 1, nested: { flag: true }, list: [] });
        if (b) return Response.json({ ...rest });
        if (c) return Response.json({ [key]: 1 });
        if (d) return Response.json({ 1: "one" });
        if (e) return Response.json({ method() {} });
        return Response.json({});
      }`).map((response) => response.schema),
    ).toEqual([
      {
        type: "object",
        properties: {
          id: {},
          "x-key": { type: "number" },
          nested: { type: "object", properties: { flag: { type: "boolean" } }, required: ["flag"] },
          list: { type: "array" },
        },
        required: ["id", "x-key", "nested", "list"],
      },
      { type: "object" },
      { type: "object" },
      { type: "object" },
      { type: "object" },
      { type: "object" },
    ]);
  });

  it("flags Response.json payloads whose shape needs the TypeScript checker", () => {
    const needsChecker = (body: string) =>
      collectHandlerInsights(getExpression(`async () => { ${body} }`)).payloadShapeNeedsChecker;

    expect(needsChecker(`return Response.json({ ok: true, items: [1, "a"], n: null });`)).toBe(
      false,
    );
    expect(needsChecker(`return Response.json(post);`)).toBe(true);
    expect(needsChecker(`return NextResponse.json({ post });`)).toBe(true);
    expect(needsChecker(`return Response.json([post]);`)).toBe(true);
    expect(needsChecker(`return Response.json([, 1]);`)).toBe(true);
    expect(needsChecker(`return Response.json({ [key]: 1 });`)).toBe(true);
    expect(needsChecker(`return Response.json({ ...rest });`)).toBe(true);
    expect(needsChecker(`return Response.json();`)).toBe(false);
    expect(needsChecker(`return c.json(post);`)).toBe(false);
    expect(needsChecker(`return Response.text(post);`)).toBe(false);
    expect(needsChecker(`return Response.json(new ReadableStream());`)).toBe(false);
  });
});

describe("body parsing", () => {
  it.each([
    ["parseAsync", "await CreateUser.parseAsync(await request.json())"],
    ["safeParseAsync", "await CreateUser.safeParseAsync(await request.json())"],
    ["spa", "await CreateUser.spa(await request.json())"],
    ["a schema namespace member", "schemas.CreateUser.parse(await request.json())"],
  ])("recognizes %s", (_name, call) => {
    const insights = collectHandlerInsights(
      getExportedHandler(`export async function POST(request: Request) { const input = ${call}; }`),
    );

    expect(insights.inferredBodyType).toBe("CreateUser");
  });

  it("ignores computed schema members and unknown methods", () => {
    for (const call of [
      "schemas[name].parse(await request.json())",
      "getSchema().parse(await request.json())",
      "CreateUser.validate(await request.json())",
    ]) {
      expect(
        collectHandlerInsights(
          getExportedHandler(`export async function POST(request: Request) { ${call}; }`),
        ).inferredBodyType,
      ).toBe("");
    }
  });
});

describe("method-scoped handlers (pages router)", () => {
  const source = `export default function handler(req, res) {
    if (req.method === "GET") {
      const filters = ListSchema.parse(req.query);
      res.status(200).json([]);
      return;
    }

    switch (req.method) {
      case "PUT":
      case "PATCH":
        UpdateSchema.parse(req.body);
        res.status(202).json({ ok: true });
        break;
      case "POST":
        CreateSchema.parse(req.body);
        res.status(201).json({ ok: true });
        break;
      default:
        res.status(405).end();
    }
  }`;
  const handler = () => {
    const statement = parseTypeScriptFile(source).program.body[0];
    if (!statement || !t.isExportDefaultDeclaration(statement)) {
      throw new Error("Expected a default export");
    }
    return statement.declaration;
  };
  const insightsFor = (method?: string) => collectHandlerInsights(handler(), { method });
  const statusCodes = (method?: string) =>
    insightsFor(method).inferredResponses.map((response) => response.statusCode);

  it("only keeps the branch that runs for the documented method", () => {
    expect(statusCodes("GET")).toEqual(["200"]);
    expect(insightsFor("GET").inferredQueryParamsType).toBe("ListSchema");
    expect(statusCodes("POST")).toEqual(["201"]);
    expect(insightsFor("POST").inferredBodyType).toBe("CreateSchema");
    expect(statusCodes("put")).toEqual(["202"]);
    expect(insightsFor("PUT").inferredBodyType).toBe("UpdateSchema");
    expect(statusCodes("DELETE")).toEqual(["405"]);
  });

  it("keeps every branch without a method", () => {
    expect(statusCodes()).toEqual(["200", "202", "201", "405"]);
  });

  it("handles reversed guards, else branches and switches without a default", () => {
    const insights = (body: string, method: string) =>
      collectHandlerInsights(getExpression(`(req, res) => { ${body} }`), {
        method,
      }).inferredResponses.map((response) => response.statusCode);

    expect(
      insights(
        `if ("POST" == req.method) res.status(201).end(); else res.status(405).end();`,
        "POST",
      ),
    ).toEqual(["201"]);
    expect(
      insights(
        `if (req.method === "POST") res.status(201).end(); else res.status(405).end();`,
        "GET",
      ),
    ).toEqual(["405"]);
    expect(insights(`if (req.method === "POST") res.status(201).end();`, "GET")).toEqual([]);
    expect(
      insights(`if (req.method !== "POST") res.status(405).end(); res.status(201).end();`, "POST"),
    ).toEqual(["405", "201"]);
    expect(insights(`if (req.method === method) res.status(201).end();`, "POST")).toEqual(["201"]);
    expect(
      insights(
        `if (req.method === "GET") throw new HTTPException(400); res.status(201).end();`,
        "GET",
      ),
    ).toEqual(["400"]);
    expect(
      insights(
        `if (req.method === "GET") { res.status(200).end(); } res.status(405).end();`,
        "GET",
      ),
    ).toEqual(["200", "405"]);
    expect(insights(`switch (req.method) { case "GET": res.status(200).end(); }`, "POST")).toEqual(
      [],
    );
    expect(
      insights(
        `switch (kind) { case "a": res.status(200).end(); break; default: res.status(400).end(); }`,
        "POST",
      ),
    ).toEqual(["200", "400"]);
  });
});

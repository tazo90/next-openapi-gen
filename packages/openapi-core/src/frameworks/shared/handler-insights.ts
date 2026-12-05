import * as t from "@babel/types";

import type {
  DataTypes,
  InferredResponseDefinition,
  OpenApiSchemaLike,
} from "../../shared/types.js";

export type HandlerValueSource = "pathParamsType" | "queryParamsType" | "bodyType";

type HandlerParsedSchemas = Partial<Record<HandlerValueSource, string>> & {
  notFoundResponse?: boolean;
  streamResponse?: boolean;
};

export type HandlerInsights = {
  inferredBodyType: string;
  inferredPathParamsType: string;
  inferredQueryParamNames: string[];
  inferredQueryParamsType: string;
  inferredResponses: InferredResponseDefinition[];
  handlerDiagnostics: NonNullable<DataTypes["diagnostics"]>;
  requiresTypeScriptChecker: boolean;
  /**
   * A `Response.json(payload)` payload whose shape only the TypeScript checker
   * can describe (an identifier, call, or object literal with non-literal values).
   */
  payloadShapeNeedsChecker: boolean;
};

type HandlerInsightOptions = {
  hasPathParams?: boolean | undefined;
  /**
   * The HTTP method being documented when one handler serves several methods
   * (Next.js pages router). Branches guarded by `req.method` for other methods
   * are skipped.
   */
  method?: string | undefined;
};

export function applyHandlerInsightsToDataTypes(
  dataTypes: DataTypes,
  handlerNode: t.Node,
  options: HandlerInsightOptions = {},
): DataTypes {
  const insights = collectHandlerInsights(handlerNode, options);
  return {
    ...dataTypes,
    ...(insights.inferredBodyType && !dataTypes.bodyType
      ? { inferredBodyType: insights.inferredBodyType }
      : {}),
    ...(insights.inferredPathParamsType && !dataTypes.pathParamsType
      ? { inferredPathParamsType: insights.inferredPathParamsType }
      : {}),
    ...(insights.inferredQueryParamsType && !dataTypes.paramsType
      ? { inferredQueryParamsType: insights.inferredQueryParamsType }
      : {}),
    ...(insights.inferredQueryParamNames.length > 0
      ? { inferredQueryParamNames: insights.inferredQueryParamNames }
      : {}),
    ...(insights.inferredResponses.length > 0
      ? { inferredResponses: insights.inferredResponses }
      : {}),
    ...(insights.handlerDiagnostics.length > 0
      ? { diagnostics: [...(dataTypes.diagnostics ?? []), ...insights.handlerDiagnostics] }
      : {}),
  };
}

export function collectHandlerInsights(
  handlerNode: t.Node,
  options: HandlerInsightOptions = {},
): HandlerInsights {
  const functionLike = getFunctionLikeNode(handlerNode);

  if (!functionLike || !functionLike.body) {
    return emptyHandlerInsights();
  }

  const queryParamNames = new Set<string>();
  const parsedSchemas: HandlerParsedSchemas = {};
  const inferredResponses: InferredResponseDefinition[] = [];
  let requiresTypeScriptChecker = false;
  let payloadShapeNeedsChecker = false;
  const aliases = new Map<string, HandlerValueSource>();
  seedParameterAliases(functionLike, aliases, options);
  const responseContext = getResponseContext(functionLike);

  const handleReturnExpression = (expression: t.Expression) => {
    const inferredResponse = inferResponseFromExpression(expression, responseContext);
    if (inferredResponse) {
      inferredResponses.push(inferredResponse);
    }
    if (requiresCheckerForExpression(expression)) {
      requiresTypeScriptChecker = true;
    }
    if (isResponseJsonWithOpaquePayload(expression)) {
      payloadShapeNeedsChecker = true;
    }
  };

  const handleStatement = (statement: t.Statement) => {
    const inferredResponse = inferResponseFromStatement(statement, responseContext);
    if (inferredResponse) {
      inferredResponses.push(inferredResponse);
    }
  };

  visitHandlerNode(
    functionLike.body,
    queryParamNames,
    aliases,
    parsedSchemas,
    handleReturnExpression,
    options,
    handleStatement,
  );

  if (!t.isBlockStatement(functionLike.body)) {
    handleReturnExpression(functionLike.body);
  }

  if (
    parsedSchemas.notFoundResponse &&
    !inferredResponses.some((response) => response.statusCode === "404")
  ) {
    inferredResponses.push({
      statusCode: "404",
      description: "Not Found",
      source: "typescript",
    });
  }

  if (parsedSchemas.streamResponse && !inferredResponses.some((response) => response.contentType)) {
    inferredResponses.push({
      statusCode: "200",
      contentType: "text/event-stream",
      schema: { type: "string" },
      description: "Streaming response",
      source: "typescript",
    });
  }

  return {
    inferredBodyType: parsedSchemas.bodyType ?? "",
    inferredPathParamsType: parsedSchemas.pathParamsType ?? "",
    inferredQueryParamNames: Array.from(queryParamNames),
    inferredQueryParamsType: parsedSchemas.queryParamsType ?? "",
    inferredResponses,
    handlerDiagnostics: buildHandlerDiagnostics(parsedSchemas),
    requiresTypeScriptChecker,
    payloadShapeNeedsChecker: payloadShapeNeedsChecker && !parsedSchemas.streamResponse,
  };
}

function emptyHandlerInsights(): HandlerInsights {
  return {
    inferredBodyType: "",
    inferredPathParamsType: "",
    inferredQueryParamNames: [],
    inferredQueryParamsType: "",
    inferredResponses: [],
    handlerDiagnostics: [],
    requiresTypeScriptChecker: false,
    payloadShapeNeedsChecker: false,
  };
}

function buildHandlerDiagnostics(
  parsedSchemas: HandlerParsedSchemas,
): NonNullable<DataTypes["diagnostics"]> {
  const diagnostics: NonNullable<DataTypes["diagnostics"]> = [];

  if (parsedSchemas.notFoundResponse) {
    diagnostics.push({
      code: "unsupported-route-feature",
      severity: "info",
      message:
        "Handler calls notFound(); add an explicit @response for 404 if you want it documented in OpenAPI.",
      metadata: {
        suggestedFix:
          "Add @response 404 <SchemaName> or an @openapi override for the 404 response.",
      },
    });
  }

  if (parsedSchemas.streamResponse) {
    diagnostics.push({
      code: "stream-response-hint",
      severity: "info",
      message:
        "Handler appears to return a streaming body. Consider @responseContentType text/event-stream (or another sequential media type) with @itemSchema for accurate OpenAPI output.",
      metadata: {
        suggestedFix: "Add @responseContentType, @itemSchema, and optional @itemEncoding tags.",
      },
    });
  }

  return diagnostics;
}

function seedParameterAliases(
  functionLike: HandlerFunctionNode,
  aliases: Map<string, HandlerValueSource>,
  options: HandlerInsightOptions,
): void {
  for (const param of functionLike.params) {
    if (t.isIdentifier(param)) {
      aliases.set(param.name, "queryParamsType");
      continue;
    }

    if (!t.isObjectPattern(param)) {
      continue;
    }

    for (const property of param.properties) {
      if (!t.isObjectProperty(property)) {
        continue;
      }

      const keyName = getPropertyName(property.key);
      if (!keyName) {
        continue;
      }

      const value = property.value;
      const source = getSourceForParameterProperty(keyName, options);
      if (source && t.isIdentifier(value)) {
        aliases.set(value.name, source);
      }
    }
  }
}

function getSourceForParameterProperty(
  propertyName: string,
  options: HandlerInsightOptions,
): HandlerValueSource | null {
  if (propertyName === "params") {
    return "pathParamsType";
  }

  if (propertyName === "request" || propertyName === "req") {
    return "queryParamsType";
  }

  if (propertyName === "query") {
    return options.hasPathParams ? "pathParamsType" : "queryParamsType";
  }

  return null;
}

function visitHandlerNode(
  node: t.Node | null | undefined,
  queryParamNames: Set<string>,
  aliases: Map<string, HandlerValueSource>,
  parsedSchemas: HandlerParsedSchemas,
  onReturnExpression: (expression: t.Expression) => void,
  options: HandlerInsightOptions,
  onStatement?: (statement: t.Statement) => void,
): void {
  if (!node) {
    return;
  }

  if (onStatement && (t.isExpressionStatement(node) || t.isThrowStatement(node))) {
    onStatement(node);
  }

  if (t.isCallExpression(node)) {
    const name = getSearchParamName(node);
    if (name) {
      queryParamNames.add(name);
    }

    const parsedSchema = getParsedSchemaFromCall(node, aliases, options);
    if (parsedSchema) {
      parsedSchemas[parsedSchema.source] ??= parsedSchema.schemaName;
    }

    if (isNotFoundCall(node)) {
      parsedSchemas.notFoundResponse = true;
    }

    if (isReadableStreamResponse(node)) {
      parsedSchemas.streamResponse = true;
    }
  }

  if (t.isVariableDeclarator(node) && t.isIdentifier(node.id) && node.init) {
    const source = getHandlerValueSource(node.init, aliases, options);
    if (source) {
      aliases.set(node.id.name, source);
    }
  }

  if (t.isReturnStatement(node) && node.argument) {
    if (t.isCallExpression(node.argument) && isReadableStreamResponse(node.argument)) {
      parsedSchemas.streamResponse = true;
    }
    onReturnExpression(node.argument);
    return;
  }

  if (isNestedFunctionNode(node)) {
    return;
  }

  if (options.method && t.isBlockStatement(node)) {
    for (const statement of node.body) {
      visitHandlerNode(
        statement,
        queryParamNames,
        aliases,
        parsedSchemas,
        onReturnExpression,
        options,
        onStatement,
      );
      // `if (req.method === "GET") { …; return; }`: nothing after it runs for GET.
      if (isMethodGuardedExit(statement, options.method)) {
        break;
      }
    }
    return;
  }

  const methodBranch = options.method ? getMethodBranch(node, options.method) : undefined;
  if (methodBranch) {
    methodBranch.forEach((branch) =>
      visitHandlerNode(
        branch,
        queryParamNames,
        aliases,
        parsedSchemas,
        onReturnExpression,
        options,
        onStatement,
      ),
    );
    return;
  }

  const visitorKeys = t.VISITOR_KEYS[node.type];
  if (!visitorKeys) {
    return;
  }

  visitorKeys.forEach((key) => {
    const value = node[key as keyof typeof node];
    if (Array.isArray(value)) {
      value.forEach((child) => {
        if (isTraversableNode(child)) {
          visitHandlerNode(
            child,
            queryParamNames,
            aliases,
            parsedSchemas,
            onReturnExpression,
            options,
            onStatement,
          );
        }
      });
      return;
    }

    if (isTraversableNode(value)) {
      visitHandlerNode(
        value,
        queryParamNames,
        aliases,
        parsedSchemas,
        onReturnExpression,
        options,
        onStatement,
      );
    }
  });
}

/**
 * For `if (req.method === "POST") … else …` and `switch (req.method)`, returns
 * the statements that run for `method`; undefined when `node` is not such a branch.
 */
function getMethodBranch(
  node: t.Node,
  method: string,
): Array<t.Node | null | undefined> | undefined {
  const normalizedMethod = method.toUpperCase();

  if (t.isIfStatement(node)) {
    const guardedMethod = getMethodGuard(node.test);
    if (!guardedMethod) {
      return undefined;
    }
    return [guardedMethod === normalizedMethod ? node.consequent : node.alternate];
  }

  if (!t.isSwitchStatement(node) || !isMethodExpression(node.discriminant)) {
    return undefined;
  }

  let startIndex = node.cases.findIndex(
    (switchCase) =>
      t.isStringLiteral(switchCase.test) &&
      switchCase.test.value.toUpperCase() === normalizedMethod,
  );
  if (startIndex === -1) {
    startIndex = node.cases.findIndex((switchCase) => !switchCase.test);
  }
  if (startIndex === -1) {
    return [];
  }

  // Grouped labels (`case "GET": case "HEAD": …`) fall through to the first non-empty body.
  const statements: t.Statement[] = [];
  for (const switchCase of node.cases.slice(startIndex)) {
    statements.push(...switchCase.consequent);
    if (switchCase.consequent.length > 0) {
      break;
    }
  }
  return statements;
}

function isMethodGuardedExit(statement: t.Statement, method: string): boolean {
  if (!t.isIfStatement(statement) || getMethodGuard(statement.test) !== method.toUpperCase()) {
    return false;
  }

  const exit = t.isBlockStatement(statement.consequent)
    ? statement.consequent.body.at(-1)
    : statement.consequent;
  return t.isReturnStatement(exit) || t.isThrowStatement(exit);
}

function getMethodGuard(test: t.Expression): string | undefined {
  if (!t.isBinaryExpression(test) || (test.operator !== "===" && test.operator !== "==")) {
    return undefined;
  }

  const { left, right } = test;
  if (isMethodExpression(left) && t.isStringLiteral(right)) {
    return right.value.toUpperCase();
  }
  if (t.isStringLiteral(left) && isMethodExpression(right)) {
    return left.value.toUpperCase();
  }
  return undefined;
}

function isMethodExpression(node: t.Node): boolean {
  return (
    t.isMemberExpression(node) &&
    !node.computed &&
    t.isIdentifier(node.property, { name: "method" })
  );
}

function getSearchParamName(node: t.CallExpression): string | null {
  if (!t.isMemberExpression(node.callee) || !t.isIdentifier(node.callee.property)) {
    return null;
  }

  const methodName = node.callee.property.name;
  if (methodName !== "get" && methodName !== "getAll" && methodName !== "has") {
    return null;
  }

  if (!isSearchParamsExpression(node.callee.object)) {
    return null;
  }

  const firstArgument = node.arguments[0];
  return t.isStringLiteral(firstArgument) ? firstArgument.value : null;
}

function getParsedSchemaFromCall(
  node: t.CallExpression,
  aliases: Map<string, HandlerValueSource>,
  options: HandlerInsightOptions,
): { schemaName: string; source: HandlerValueSource } | null {
  if (!t.isMemberExpression(node.callee) || !t.isIdentifier(node.callee.property)) {
    return null;
  }

  if (!SCHEMA_PARSE_METHODS.has(node.callee.property.name)) {
    return null;
  }

  const schemaName = getSchemaReferenceName(node.callee.object);
  if (!schemaName) {
    return null;
  }

  const firstArgument = node.arguments[0];
  if (!firstArgument || t.isArgumentPlaceholder(firstArgument)) {
    return null;
  }

  const source = getHandlerValueSource(firstArgument, aliases, options);
  return source ? { schemaName, source } : null;
}

const SCHEMA_PARSE_METHODS = new Set(["parse", "safeParse", "parseAsync", "safeParseAsync", "spa"]);

function getSchemaReferenceName(node: t.Node): string | null {
  if (t.isIdentifier(node)) {
    return node.name;
  }

  // `schemas.CreateUser.parse(...)`: the schema is registered under its own name.
  if (t.isMemberExpression(node) && !node.computed && t.isIdentifier(node.property)) {
    return node.property.name;
  }

  return null;
}

function getHandlerValueSource(
  node: t.Node,
  aliases: Map<string, HandlerValueSource>,
  options: HandlerInsightOptions,
): HandlerValueSource | null {
  if (t.isIdentifier(node)) {
    return aliases.get(node.name) ?? null;
  }

  if (t.isAwaitExpression(node)) {
    return getHandlerValueSource(node.argument, aliases, options);
  }

  if (isContextParamsExpression(node)) {
    return "pathParamsType";
  }

  if (isRequestQueryExpression(node)) {
    return options.hasPathParams ? "pathParamsType" : "queryParamsType";
  }

  if (
    isJsonBodyExpression(node) ||
    isFormDataExpression(node) ||
    (t.isMemberExpression(node) && t.isIdentifier(node.property, { name: "body" }))
  ) {
    return "bodyType";
  }

  if (containsSearchParams(node)) {
    return "queryParamsType";
  }

  return null;
}

function isContextParamsExpression(node: t.Node): boolean {
  return (
    (t.isMemberExpression(node) &&
      t.isIdentifier(node.property, { name: "params" }) &&
      t.isIdentifier(node.object)) ||
    isNamedCall(node, "getRouterParam") ||
    isMemberCall(node, "param")
  );
}

function isRequestQueryExpression(node: t.Node): boolean {
  return (
    (t.isMemberExpression(node) &&
      t.isIdentifier(node.property, { name: "query" }) &&
      t.isIdentifier(node.object)) ||
    isNamedCall(node, "getQuery")
  );
}

function isJsonBodyExpression(node: t.Node): boolean {
  return isRequestMethodCall(node, "json") || isNamedCall(node, "readBody");
}

function isNamedCall(node: t.Node, name: string): boolean {
  return t.isCallExpression(node) && t.isIdentifier(node.callee, { name });
}

function isMemberCall(node: t.Node, methodName: string): boolean {
  return (
    t.isCallExpression(node) &&
    t.isMemberExpression(node.callee) &&
    t.isIdentifier(node.callee.property, { name: methodName })
  );
}

function isFormDataExpression(node: t.Node): boolean {
  return isRequestMethodCall(node, "formData");
}

function isRequestMethodCall(node: t.Node, methodName: string): boolean {
  return (
    t.isCallExpression(node) &&
    t.isMemberExpression(node.callee) &&
    t.isIdentifier(node.callee.property, { name: methodName }) &&
    (t.isIdentifier(node.callee.object) ||
      (t.isMemberExpression(node.callee.object) &&
        t.isIdentifier(node.callee.object.property, { name: "req" })))
  );
}

function containsSearchParams(node: t.Node): boolean {
  if (isSearchParamsExpression(node)) {
    return true;
  }

  const visitorKeys = t.VISITOR_KEYS[node.type];
  if (!visitorKeys) {
    return false;
  }

  return visitorKeys.some((key) => {
    const value = node[key as keyof typeof node];
    if (Array.isArray(value)) {
      return value.some((child) => isTraversableNode(child) && containsSearchParams(child));
    }

    return isTraversableNode(value) && containsSearchParams(value);
  });
}

function isSearchParamsExpression(node: t.Node): boolean {
  return (
    (t.isMemberExpression(node) && t.isIdentifier(node.property, { name: "searchParams" })) ||
    (t.isIdentifier(node) && node.name === "searchParams")
  );
}

function isNotFoundCall(node: t.CallExpression): boolean {
  return (
    t.isIdentifier(node.callee, { name: "notFound" }) ||
    (t.isMemberExpression(node.callee) &&
      t.isIdentifier(node.callee.property, { name: "notFound" }) &&
      t.isIdentifier(node.callee.object, { name: "next" }))
  );
}

function isReadableStreamResponse(node: t.CallExpression): boolean {
  if (!t.isMemberExpression(node.callee) || !t.isIdentifier(node.callee.property)) {
    return false;
  }

  if (node.callee.property.name !== "json") {
    return false;
  }

  const firstArgument = node.arguments[0];
  return Boolean(firstArgument && containsReadableStream(firstArgument));
}

function containsReadableStream(node: t.Node): boolean {
  if (t.isNewExpression(node) && t.isIdentifier(node.callee, { name: "ReadableStream" })) {
    return true;
  }

  const visitorKeys = t.VISITOR_KEYS[node.type];
  if (!visitorKeys) {
    return false;
  }

  return visitorKeys.some((key) => {
    const value = node[key as keyof typeof node];
    if (Array.isArray(value)) {
      return value.some((child) => isTraversableNode(child) && containsReadableStream(child));
    }

    return isTraversableNode(value) && containsReadableStream(value);
  });
}

function requiresCheckerForExpression(expression: t.Expression): boolean {
  if (t.isCallExpression(expression) && t.isMemberExpression(expression.callee)) {
    const property = expression.callee.property;
    if (!t.isIdentifier(property)) {
      return false;
    }

    const object = expression.callee.object;
    if (!t.isIdentifier(object)) {
      return false;
    }

    const isResponseFactory = object.name === "Response" || object.name === "NextResponse";
    if (!isResponseFactory) {
      return false;
    }

    return property.name === "json" && Boolean(expression.arguments[1]);
  }

  return t.isNewExpression(expression) && t.isIdentifier(expression.callee, { name: "Response" });
}

type ResponseContext = {
  /** Hono-style context parameter (`c` in `(c) => c.json(...)`). */
  contextName?: string | undefined;
  /** Express-style response parameter (`res` in `(req, res) => res.json(...)`). */
  responseName?: string | undefined;
};

function getResponseContext(functionLike: HandlerFunctionNode): ResponseContext {
  const [first, second] = functionLike.params;
  return {
    contextName: t.isIdentifier(first) ? first.name : undefined,
    responseName: t.isIdentifier(second) ? second.name : undefined,
  };
}

function inferResponseFromStatement(
  statement: t.Statement,
  context: ResponseContext,
): InferredResponseDefinition | undefined {
  if (t.isThrowStatement(statement)) {
    return inferResponseFromThrow(statement.argument);
  }

  if (t.isExpressionStatement(statement)) {
    const expression = t.isAwaitExpression(statement.expression)
      ? statement.expression.argument
      : statement.expression;
    return inferExpressResponse(expression, context);
  }

  return undefined;
}

/** Hono's `throw new HTTPException(401, { message })`. */
function inferResponseFromThrow(argument: t.Expression): InferredResponseDefinition | undefined {
  if (!t.isNewExpression(argument) || !t.isIdentifier(argument.callee, { name: "HTTPException" })) {
    return undefined;
  }

  const statusCode = getStatusCodeArgument(argument.arguments[0]);
  return statusCode ? { statusCode, source: "typescript" } : undefined;
}

function isResponseJsonWithOpaquePayload(expression: t.Expression): boolean {
  if (
    !t.isCallExpression(expression) ||
    !t.isMemberExpression(expression.callee) ||
    !t.isIdentifier(expression.callee.property, { name: "json" }) ||
    !(
      t.isIdentifier(expression.callee.object, { name: "Response" }) ||
      t.isIdentifier(expression.callee.object, { name: "NextResponse" })
    )
  ) {
    return false;
  }

  const payload = expression.arguments[0];
  return payload !== undefined && !isLiteralShape(payload);
}

/** A payload whose JSON shape is fully known from the syntax alone. */
function isLiteralShape(node: t.Node): boolean {
  if (isPrimitiveLiteral(node)) {
    return true;
  }

  if (t.isArrayExpression(node)) {
    return node.elements.every((element) => element !== null && isLiteralShape(element));
  }

  return (
    t.isObjectExpression(node) &&
    node.properties.every(
      (property) =>
        t.isObjectProperty(property) && !property.computed && isLiteralShape(property.value),
    )
  );
}

function inferResponseFromExpression(
  expression: t.Expression,
  context: ResponseContext,
): InferredResponseDefinition | undefined {
  if (t.isAwaitExpression(expression)) {
    return inferResponseFromExpression(expression.argument, context);
  }

  const redirectStatus = getRedirectResponseStatus(expression);
  if (redirectStatus) {
    return {
      statusCode: redirectStatus,
      description: "Redirect response",
      source: "typescript",
    };
  }

  if (
    t.isNewExpression(expression) &&
    (t.isIdentifier(expression.callee, { name: "Response" }) ||
      t.isIdentifier(expression.callee, { name: "NextResponse" }))
  ) {
    return inferResponseConstructor(expression.arguments[0], expression.arguments[1]);
  }

  if (!t.isCallExpression(expression) || !t.isMemberExpression(expression.callee)) {
    return undefined;
  }

  const calleeObject = expression.callee.object;
  const property = expression.callee.property;
  if (t.isIdentifier(calleeObject) && t.isIdentifier(property)) {
    if (calleeObject.name === "Response" || calleeObject.name === "NextResponse") {
      return property.name === "json"
        ? inferJsonResponse(expression.arguments[0], expression.arguments[1])
        : undefined;
    }

    if (context.contextName && calleeObject.name === context.contextName) {
      return inferContextResponse(property.name, expression.arguments);
    }
  }

  return inferExpressResponse(expression, context);
}

function inferJsonResponse(
  payload: t.CallExpression["arguments"][number] | undefined,
  statusArgument: t.CallExpression["arguments"][number] | undefined,
): InferredResponseDefinition | undefined {
  const statusCode = getStatusCodeArgument(statusArgument);
  const schema = inferSchemaFromJsonArgument(payload);
  if (!schema) {
    return statusCode === "204" ? { statusCode, source: "typescript" } : undefined;
  }

  return {
    statusCode: statusCode || "200",
    schema,
    source: "typescript",
  };
}

/** `new Response(body, init)`, `new NextResponse(body, init)` and Hono's `c.body(body, status)`. */
function inferResponseConstructor(
  body: t.CallExpression["arguments"][number] | undefined,
  init: t.CallExpression["arguments"][number] | undefined,
): InferredResponseDefinition | undefined {
  const statusCode = getStatusCodeArgument(init);
  const hasTextBody = Boolean(body && isStringExpression(body));

  if (!statusCode && !hasTextBody) {
    return undefined;
  }

  return {
    statusCode: statusCode || "200",
    ...(hasTextBody && statusCode !== "204"
      ? { schema: { type: "string" }, contentType: "text/plain" }
      : {}),
    source: "typescript",
  };
}

/** Hono context helpers: `c.json(x, 404)`, `c.text("ok")`, `c.redirect(url)`, ... */
function inferContextResponse(
  methodName: string,
  args: t.CallExpression["arguments"],
): InferredResponseDefinition | undefined {
  switch (methodName) {
    case "json":
      return args.length > 0 ? inferJsonResponse(args[0], args[1]) : undefined;
    case "text":
    case "html":
      return args.length > 0
        ? {
            statusCode: getStatusCodeArgument(args[1]) || "200",
            contentType: methodName === "text" ? "text/plain" : "text/html",
            schema: { type: "string" },
            source: "typescript",
          }
        : undefined;
    case "body":
    case "newResponse":
      return args.length > 0 ? inferResponseConstructor(args[0], args[1]) : undefined;
    case "redirect":
      return args.length > 0
        ? {
            statusCode: getStatusCodeArgument(args[1]) || "302",
            description: "Redirect response",
            source: "typescript",
          }
        : undefined;
    case "notFound":
      return { statusCode: "404", source: "typescript" };
    default:
      return undefined;
  }
}

/**
 * Express response helpers on the handler's response parameter:
 * `res.json(x)`, `res.status(201).json(x)`, `res.sendStatus(204)`, `res.redirect(url)`, ...
 */
function inferExpressResponse(
  expression: t.Expression,
  context: ResponseContext,
): InferredResponseDefinition | undefined {
  if (
    !context.responseName ||
    !t.isCallExpression(expression) ||
    !t.isMemberExpression(expression.callee) ||
    !t.isIdentifier(expression.callee.property)
  ) {
    return undefined;
  }

  let receiver: t.Node = expression.callee.object;
  let statusCode: string | undefined;
  // Walk `res.status(404).set(...).json(x)` back to `res`, picking up `.status(n)` on the way.
  while (t.isCallExpression(receiver) && t.isMemberExpression(receiver.callee)) {
    if (t.isIdentifier(receiver.callee.property, { name: "status" })) {
      statusCode ??= getStatusCodeArgument(receiver.arguments[0]);
    }
    receiver = receiver.callee.object;
  }

  if (!t.isIdentifier(receiver, { name: context.responseName })) {
    return undefined;
  }

  const args = expression.arguments;
  switch (expression.callee.property.name) {
    case "json": {
      const response = inferJsonResponse(args[0], undefined);
      return response ? { ...response, statusCode: statusCode || response.statusCode } : undefined;
    }
    case "send":
      return args[0] && isStringExpression(args[0])
        ? {
            statusCode: statusCode || "200",
            contentType: "text/html",
            schema: { type: "string" },
            source: "typescript",
          }
        : { statusCode: statusCode || "200", source: "typescript" };
    case "end":
      return { statusCode: statusCode || "200", source: "typescript" };
    case "sendStatus": {
      const code = getStatusCodeArgument(args[0]);
      return code ? { statusCode: code, source: "typescript" } : undefined;
    }
    case "redirect":
      return {
        statusCode: (args.length > 1 ? getStatusCodeArgument(args[0]) : undefined) || "302",
        description: "Redirect response",
        source: "typescript",
      };
    default:
      return undefined;
  }
}

function getRedirectResponseStatus(expression: t.Expression): string | undefined {
  if (!t.isCallExpression(expression) || !t.isMemberExpression(expression.callee)) {
    return undefined;
  }

  const calleeObject = expression.callee.object;
  if (
    !t.isIdentifier(expression.callee.property, { name: "redirect" }) ||
    !t.isIdentifier(calleeObject) ||
    (calleeObject.name !== "Response" && calleeObject.name !== "NextResponse")
  ) {
    return undefined;
  }

  return getStatusCodeArgument(expression.arguments[1]) || "307";
}

/** Reads a literal status from `404` or `{ status: 404 }`. */
function getStatusCodeArgument(
  argument: t.CallExpression["arguments"][number] | undefined,
): string | undefined {
  if (!argument) {
    return undefined;
  }

  if (t.isNumericLiteral(argument)) {
    return String(argument.value);
  }

  if (!t.isObjectExpression(argument)) {
    return undefined;
  }

  for (const property of argument.properties) {
    if (!t.isObjectProperty(property) || !isPropertyNamed(property, "status")) {
      continue;
    }

    const value = property.value;
    if (t.isNumericLiteral(value)) {
      return String(value.value);
    }
  }

  return undefined;
}

function isStringExpression(node: t.Node): boolean {
  return t.isStringLiteral(node) || t.isTemplateLiteral(node);
}

function isPrimitiveLiteral(node: t.Node): boolean {
  return (
    isStringExpression(node) ||
    t.isNumericLiteral(node) ||
    t.isBooleanLiteral(node) ||
    t.isNullLiteral(node)
  );
}

function inferSchemaFromJsonArgument(
  argument: t.CallExpression["arguments"][number] | undefined,
): OpenApiSchemaLike | undefined {
  if (!argument) {
    return { type: "object" };
  }

  if (t.isSpreadElement(argument)) {
    return undefined;
  }

  if (t.isNullLiteral(argument)) {
    return { type: "null" };
  }

  if (t.isStringLiteral(argument) || t.isTemplateLiteral(argument)) {
    return { type: "string" };
  }

  if (t.isNumericLiteral(argument)) {
    return { type: "number" };
  }

  if (t.isBooleanLiteral(argument)) {
    return { type: "boolean" };
  }

  if (t.isArrayExpression(argument)) {
    const itemSchema = argument.elements
      .map((element) =>
        element && !t.isSpreadElement(element) ? inferSchemaFromJsonArgument(element) : undefined,
      )
      .find((schema): schema is OpenApiSchemaLike => Boolean(schema));
    return {
      type: "array",
      ...(itemSchema ? { items: itemSchema } : {}),
    };
  }

  if (t.isObjectExpression(argument)) {
    return inferObjectLiteralSchema(argument);
  }

  if (
    t.isIdentifier(argument) ||
    t.isCallExpression(argument) ||
    t.isMemberExpression(argument) ||
    t.isAwaitExpression(argument)
  ) {
    return { type: "object" };
  }

  return undefined;
}

/**
 * Describes an object literal's own keys. Spreads, computed keys and methods
 * hide part of the shape, so those fall back to a bare object.
 */
function inferObjectLiteralSchema(argument: t.ObjectExpression): OpenApiSchemaLike {
  const properties: Record<string, OpenApiSchemaLike> = {};
  for (const property of argument.properties) {
    if (!t.isObjectProperty(property) || property.computed) {
      return { type: "object" };
    }

    const name = getPropertyName(property.key);
    if (!name) {
      return { type: "object" };
    }

    const value = property.value;
    properties[name] =
      (t.isExpression(value) &&
      (isPrimitiveLiteral(value) || t.isArrayExpression(value) || t.isObjectExpression(value))
        ? inferSchemaFromJsonArgument(value)
        : undefined) ?? {};
  }

  const names = Object.keys(properties);
  return names.length > 0 ? { type: "object", properties, required: names } : { type: "object" };
}

function isPropertyNamed(property: t.ObjectProperty, name: string): boolean {
  const propertyName = getPropertyName(property.key);
  return propertyName === name;
}

function getPropertyName(key: t.Node): string | null {
  if (t.isIdentifier(key)) {
    return key.name;
  }

  if (t.isStringLiteral(key)) {
    return key.value;
  }

  return null;
}

export type HandlerFunctionNode =
  | t.FunctionDeclaration
  | t.FunctionExpression
  | t.ArrowFunctionExpression;

/**
 * Resolves the function that implements a route handler. Accepts the handler
 * itself (function declaration/expression or arrow, as passed to Hono/Express
 * call-expression routes) or a variable declarator, and unwraps
 * `satisfies`/`as`/parentheses and wrapper calls such as `withAuth(handler)`
 * or `bsb.route(handler)` by following the last function argument.
 */
export function getFunctionLikeNode(
  handlerNode: t.Node | null | undefined,
): HandlerFunctionNode | null {
  if (!handlerNode) {
    return null;
  }

  if (
    t.isFunctionDeclaration(handlerNode) ||
    t.isFunctionExpression(handlerNode) ||
    t.isArrowFunctionExpression(handlerNode)
  ) {
    return handlerNode;
  }

  if (t.isVariableDeclarator(handlerNode)) {
    return getFunctionLikeNode(handlerNode.init);
  }

  if (
    t.isTSSatisfiesExpression(handlerNode) ||
    t.isTSAsExpression(handlerNode) ||
    t.isTSNonNullExpression(handlerNode) ||
    t.isParenthesizedExpression(handlerNode)
  ) {
    return getFunctionLikeNode(handlerNode.expression);
  }

  if (t.isCallExpression(handlerNode)) {
    for (let index = handlerNode.arguments.length - 1; index >= 0; index -= 1) {
      const argument = handlerNode.arguments[index];
      const functionLike =
        argument && !t.isSpreadElement(argument) && !t.isArgumentPlaceholder(argument)
          ? getFunctionLikeNode(argument)
          : null;
      if (functionLike) {
        return functionLike;
      }
    }
  }

  return null;
}

function isNestedFunctionNode(node: t.Node): boolean {
  return (
    t.isFunctionDeclaration(node) ||
    t.isFunctionExpression(node) ||
    t.isArrowFunctionExpression(node) ||
    t.isObjectMethod(node) ||
    t.isClassMethod(node)
  );
}

function isTraversableNode(value: unknown): value is t.Node {
  if (!value || typeof value !== "object" || !("type" in value)) {
    return false;
  }

  const { type } = value;
  return typeof type === "string" && type in t.VISITOR_KEYS;
}

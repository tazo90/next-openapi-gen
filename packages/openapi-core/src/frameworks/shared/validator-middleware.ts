import * as t from "@babel/types";

import type { DataTypes } from "../../shared/types.js";

export type ValidatorMiddlewareSchemas = {
  body?: string | undefined;
  bodyContentType?: string | undefined;
  query?: string | undefined;
  pathParams?: string | undefined;
  headers?: string | undefined;
};

// `zValidator`, `vValidator`, `sValidator`, `tbValidator`, `arktypeValidator`, Hono's `validator`.
const VALIDATOR_CALLEE_RE = /^(?:validator|[A-Za-z]*Validator)$/;
const PARSE_METHODS = new Set(["parse", "parseAsync", "safeParse", "safeParseAsync"]);

/**
 * Reads Hono validator middleware passed to a route call, for example
 * `app.post("/posts", zValidator("json", CreatePost), handler)` or
 * `validator("query", (value) => ListQuery.parse(value))`.
 */
export function collectValidatorMiddlewareSchemas(
  node: t.CallExpression,
): ValidatorMiddlewareSchemas {
  const schemas: ValidatorMiddlewareSchemas = {};

  for (const argument of node.arguments) {
    if (!t.isCallExpression(argument) || !isValidatorCallee(argument.callee)) {
      continue;
    }

    const [targetArgument, schemaArgument] = argument.arguments;
    if (!t.isStringLiteral(targetArgument) || !schemaArgument) {
      continue;
    }

    const schemaName = getSchemaName(schemaArgument);
    if (!schemaName) {
      continue;
    }

    switch (targetArgument.value) {
      case "json":
        schemas.body = schemaName;
        schemas.bodyContentType = undefined;
        break;
      case "form":
        schemas.body = schemaName;
        schemas.bodyContentType = "multipart/form-data";
        break;
      case "query":
        schemas.query = schemaName;
        break;
      case "param":
        schemas.pathParams = schemaName;
        break;
      case "header":
        schemas.headers = schemaName;
        break;
    }
  }

  return schemas;
}

/**
 * Validator middleware is authoritative over handler-body inference, but explicit JSDoc
 * annotations (`@body`, `@params`, `@pathParams`, `@header`, `@contentType`) still win.
 */
export function applyValidatorMiddlewareSchemas(
  dataTypes: DataTypes,
  schemas: ValidatorMiddlewareSchemas,
): DataTypes {
  const result: DataTypes = { ...dataTypes };

  if (schemas.body && !dataTypes.bodyType) {
    result.inferredBodyType = schemas.body;
    if (schemas.bodyContentType && !dataTypes.contentType) {
      result.contentType = schemas.bodyContentType;
    }
  }

  if (schemas.query && !dataTypes.paramsType) {
    result.inferredQueryParamsType = schemas.query;
  }

  if (schemas.pathParams && !dataTypes.pathParamsType) {
    result.inferredPathParamsType = schemas.pathParams;
  }

  if (schemas.headers && !dataTypes.headerType) {
    result.headerType = schemas.headers;
  }

  return result;
}

function isValidatorCallee(callee: t.CallExpression["callee"]): boolean {
  if (t.isIdentifier(callee)) {
    return VALIDATOR_CALLEE_RE.test(callee.name);
  }

  return (
    t.isMemberExpression(callee) &&
    t.isIdentifier(callee.property) &&
    VALIDATOR_CALLEE_RE.test(callee.property.name)
  );
}

function getSchemaName(node: t.Node): string | null {
  if (t.isIdentifier(node)) {
    return node.name;
  }

  if (t.isMemberExpression(node) && t.isIdentifier(node.property) && !node.computed) {
    return node.property.name;
  }

  // `validator("json", (value) => Schema.parse(value))`
  if (t.isArrowFunctionExpression(node) || t.isFunctionExpression(node)) {
    const body = t.isBlockStatement(node.body)
      ? node.body.body.find((statement): statement is t.ReturnStatement =>
          t.isReturnStatement(statement),
        )?.argument
      : node.body;
    const call = body && t.isAwaitExpression(body) ? body.argument : body;
    if (
      call &&
      t.isCallExpression(call) &&
      t.isMemberExpression(call.callee) &&
      t.isIdentifier(call.callee.property) &&
      PARSE_METHODS.has(call.callee.property.name)
    ) {
      return getSchemaName(call.callee.object);
    }
  }

  return null;
}

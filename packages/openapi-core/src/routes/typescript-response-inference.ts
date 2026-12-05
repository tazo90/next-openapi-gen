import type * as ts from "typescript";

import { logger } from "../shared/logger.js";
import type { Diagnostic, InferredResponseDefinition, OpenApiSchemaLike } from "../shared/types.js";
import { getTypeScriptAdapter, getTypeScriptProject } from "../shared/typescript-project.js";
import {
  isTypeScriptUnavailableError,
  type TypeScriptRuntime,
} from "../shared/typescript-runtime.js";

type InferredRouteResponses = {
  responses: InferredResponseDefinition[];
  diagnostics: Diagnostic[];
};

const exportNodeCache = new WeakMap<ts.SourceFile, Map<string, ts.Node>>();
const inferredResponseCache = new WeakMap<ts.SourceFile, Map<string, InferredRouteResponses>>();
const warnedUnavailableTypeScriptPackages = new Set<string>();

export function inferResponsesForExport(
  filePath: string,
  exportName: string,
): InferredRouteResponses {
  return (
    inferResponsesForExports(filePath, [exportName]).get(exportName) ?? {
      responses: [],
      diagnostics: [],
    }
  );
}

export function inferResponsesForExports(
  filePath: string,
  exportNames: readonly string[],
): Map<string, InferredRouteResponses> {
  try {
    const adapter = getTypeScriptAdapter(filePath);
    if (adapter.kind === "native") {
      return adapter.inferResponsesForExports(filePath, exportNames);
    }
  } catch (error) {
    if (isTypeScriptUnavailableError(error)) {
      warnTypeScriptUnavailable(error.packagePath, error.message);
      return new Map();
    }

    throw error;
  }

  let project: ReturnType<typeof getTypeScriptProject>;
  try {
    project = getTypeScriptProject(filePath);
  } catch (error) {
    if (isTypeScriptUnavailableError(error)) {
      warnTypeScriptUnavailable(error.packagePath, error.message);
      return new Map();
    }

    throw error;
  }

  const ts = project.ts;
  const sourceFile = project.program.getSourceFile(filePath);
  if (!sourceFile) {
    return new Map();
  }

  const exportNodeMap = getExportNodeMap(sourceFile, ts);
  const requestedExportNames = Array.from(
    new Set(exportNames.filter((exportName) => exportNodeMap.has(exportName))),
  );
  if (requestedExportNames.length === 0) {
    return new Map();
  }

  const cachedResponseMap = getOrCreateInferredResponseCache(sourceFile);
  const missingExportNames = requestedExportNames.filter(
    (exportName) => !cachedResponseMap.has(exportName),
  );
  if (missingExportNames.length > 0) {
    inferResponsesForSourceFile(
      sourceFile,
      exportNodeMap,
      missingExportNames,
      project.checker,
      ts,
    ).forEach((result, exportName) => {
      cachedResponseMap.set(exportName, result);
    });
  }

  return new Map(
    requestedExportNames.flatMap((exportName) => {
      const cachedResponse = cachedResponseMap.get(exportName);
      return cachedResponse ? [[exportName, cachedResponse] as const] : [];
    }),
  );
}

function warnTypeScriptUnavailable(packagePath: string, message: string): void {
  if (warnedUnavailableTypeScriptPackages.has(packagePath)) {
    return;
  }

  warnedUnavailableTypeScriptPackages.add(packagePath);
  logger.warn(`Skipping TypeScript response inference: ${message}`);
}

function getExportNodeMap(sourceFile: ts.SourceFile, ts: TypeScriptRuntime): Map<string, ts.Node> {
  const cachedNodes = exportNodeCache.get(sourceFile);
  if (cachedNodes) {
    return cachedNodes;
  }

  const exportNodes = new Map<string, ts.Node>();
  const localNodes = new Map<string, ts.Node>();
  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text) {
      localNodes.set(statement.name.text, statement);
      if (hasExportModifier(statement, ts)) {
        exportNodes.set(statement.name.text, statement);
      }
      continue;
    }

    if (ts.isVariableStatement(statement)) {
      const isExported = hasExportModifier(statement, ts);
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          localNodes.set(declaration.name.text, declaration);
          if (isExported) {
            exportNodes.set(declaration.name.text, declaration);
          }
        }
      }
    }
  }

  // `export { handler as GET }` points at a local declaration.
  for (const statement of sourceFile.statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      statement.moduleSpecifier ||
      !statement.exportClause ||
      !ts.isNamedExports(statement.exportClause)
    ) {
      continue;
    }

    for (const element of statement.exportClause.elements) {
      const localNode = localNodes.get((element.propertyName ?? element.name).text);
      if (localNode) {
        exportNodes.set(element.name.text, localNode);
      }
    }
  }

  exportNodeCache.set(sourceFile, exportNodes);
  return exportNodes;
}

function getOrCreateInferredResponseCache(
  sourceFile: ts.SourceFile,
): Map<string, InferredRouteResponses> {
  let cachedResponses = inferredResponseCache.get(sourceFile);
  if (!cachedResponses) {
    cachedResponses = new Map<string, InferredRouteResponses>();
    inferredResponseCache.set(sourceFile, cachedResponses);
  }

  return cachedResponses;
}

function inferResponsesForSourceFile(
  sourceFile: ts.SourceFile,
  exportNodeMap: Map<string, ts.Node>,
  exportNames: readonly string[],
  checker: ts.TypeChecker,
  ts: TypeScriptRuntime,
): Map<string, InferredRouteResponses> {
  const inferredResponses = new Map<string, InferredRouteResponses>();

  exportNames.forEach((exportName) => {
    const exportNode = exportNodeMap.get(exportName);
    if (!exportNode) {
      return;
    }

    const result = inferResponsesForExportNode(sourceFile, exportNode, checker, ts);
    inferredResponses.set(exportName, result);
  });

  return inferredResponses;
}

function inferResponsesForExportNode(
  sourceFile: ts.SourceFile,
  exportNode: ts.Node,
  checker: ts.TypeChecker,
  ts: TypeScriptRuntime,
): InferredRouteResponses {
  const diagnostics: Diagnostic[] = [];
  const responses = inferResponsesFromReturns(exportNode, sourceFile, checker, diagnostics, ts);
  if (responses.length > 0) {
    return { responses, diagnostics };
  }

  const signatureResponse = inferResponseFromSignature(exportNode, checker, ts);
  return {
    responses: signatureResponse ? [signatureResponse] : [],
    diagnostics,
  };
}

function hasExportModifier(node: ts.Node, ts: TypeScriptRuntime): boolean {
  if (!ts.canHaveModifiers(node)) {
    return false;
  }

  return Boolean(
    ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword),
  );
}

function inferResponsesFromReturns(
  exportNode: ts.Node,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  diagnostics: Diagnostic[],
  ts: TypeScriptRuntime,
): InferredResponseDefinition[] {
  const functionLike = getFunctionLikeNode(exportNode, ts);
  if (!functionLike?.body) {
    return [];
  }

  const responses: InferredResponseDefinition[] = [];
  const onReturnExpression = (expression: ts.Expression) => {
    const inferredResponse = inferResponseFromExpression(expression, sourceFile, checker, ts);
    if (inferredResponse) {
      responses.push(inferredResponse);
      return;
    }

    diagnostics.push({
      code: "response-inference-unresolved",
      severity: "warning",
      message:
        "Could not fully infer a response schema from a return statement. Add an explicit @response tag to make the output deterministic.",
      filePath: sourceFile.fileName,
    });
  };
  if (ts.isBlock(functionLike.body)) {
    visitReturns(functionLike.body, onReturnExpression, ts);
  } else {
    onReturnExpression(functionLike.body);
  }

  return dedupeResponses(responses);
}

function inferResponseFromExpression(
  expression: ts.Expression,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  ts: TypeScriptRuntime,
): InferredResponseDefinition | undefined {
  if (ts.isCallExpression(expression)) {
    const calleeText = expression.expression.getText(sourceFile);
    if (calleeText === "NextResponse.json" || calleeText === "Response.json") {
      const responseType = extractNamedResponseType(
        checker.getTypeAtLocation(expression),
        checker,
        ts,
      );
      const type = expression.arguments[0]
        ? checker.getTypeAtLocation(expression.arguments[0])
        : undefined;
      const candidate = responseType
        ? { typeName: responseType }
        : type
          ? toSchemaCandidate(type, checker, ts)
          : {};
      return {
        ...candidate,
        statusCode: getStatusCodeFromInit(expression.arguments[1], ts) || "200",
        contentType: "application/json",
        source: "typescript",
      };
    }

    if (calleeText === "NextResponse.redirect" || calleeText === "Response.redirect") {
      return {
        statusCode: getStatusCodeFromRedirectCall(expression, ts) || "302",
        source: "typescript",
      };
    }
  }

  if (
    ts.isNewExpression(expression) &&
    expression.expression.getText(sourceFile) === "Response" &&
    getStatusCodeFromInit(expression.arguments?.[1], ts) === "204"
  ) {
    return {
      statusCode: "204",
      source: "typescript",
    };
  }

  return undefined;
}

function inferResponseFromSignature(
  exportNode: ts.Node,
  checker: ts.TypeChecker,
  ts: TypeScriptRuntime,
): InferredResponseDefinition | undefined {
  const signatureNode = getFunctionLikeNode(exportNode, ts);
  if (!signatureNode) {
    return undefined;
  }

  const signature = checker.getSignatureFromDeclaration(signatureNode);
  if (!signature) {
    return undefined;
  }

  let returnType = checker.getReturnTypeOfSignature(signature);
  returnType = unwrapPromiseType(returnType, checker);
  const typeName = extractNamedResponseType(returnType, checker, ts);
  if (typeName) {
    return {
      typeName,
      source: "typescript",
    };
  }

  const genericResponseType = checker.getTypeArguments(returnType as ts.TypeReference)[0];
  if (genericResponseType && isGenericInstantiation(genericResponseType, checker, ts)) {
    return {
      schema: typeToOpenApiSchema(genericResponseType, checker, new Set<string>(), ts),
      source: "typescript",
    };
  }

  return undefined;
}

function getFunctionLikeNode(
  node: ts.Node | undefined,
  ts: TypeScriptRuntime,
): ts.FunctionLikeDeclaration | undefined {
  if (!node) {
    return undefined;
  }

  if (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    return node;
  }

  if (ts.isVariableDeclaration(node)) {
    return getFunctionLikeNode(node.initializer, ts);
  }

  if (
    ts.isSatisfiesExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isParenthesizedExpression(node)
  ) {
    return getFunctionLikeNode(node.expression, ts);
  }

  if (ts.isCallExpression(node)) {
    for (let index = node.arguments.length - 1; index >= 0; index -= 1) {
      const functionLike = getFunctionLikeNode(node.arguments[index], ts);
      if (functionLike) {
        return functionLike;
      }
    }
  }

  return undefined;
}

function visitReturns(
  node: ts.Node,
  visitor: (expression: ts.Expression) => void,
  ts: TypeScriptRuntime,
): void {
  ts.forEachChild(node, (child) => {
    if (ts.isReturnStatement(child) && child.expression) {
      visitor(child.expression);
      return;
    }

    if (
      ts.isFunctionDeclaration(child) ||
      ts.isArrowFunction(child) ||
      ts.isFunctionExpression(child) ||
      ts.isMethodDeclaration(child)
    ) {
      return;
    }

    visitReturns(child, visitor, ts);
  });
}

function getStatusCodeFromInit(
  node: ts.Node | undefined,
  ts: TypeScriptRuntime,
): string | undefined {
  if (!node || !ts.isObjectLiteralExpression(node)) {
    return undefined;
  }

  for (const property of node.properties) {
    if (
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === "status" &&
      ts.isNumericLiteral(property.initializer)
    ) {
      return property.initializer.text;
    }
  }

  return undefined;
}

function getStatusCodeFromRedirectCall(
  expression: ts.CallExpression,
  ts: TypeScriptRuntime,
): string | undefined {
  const statusArgument = expression.arguments[1];
  if (statusArgument && ts.isNumericLiteral(statusArgument)) {
    return statusArgument.text;
  }

  if (!statusArgument || !ts.isObjectLiteralExpression(statusArgument)) {
    return undefined;
  }

  return getStatusCodeFromInit(statusArgument, ts);
}

function toSchemaCandidate(
  type: ts.Type,
  checker: ts.TypeChecker,
  ts: TypeScriptRuntime,
): Pick<InferredResponseDefinition, "typeName" | "schema"> {
  const typeName = extractNamedType(type, checker, ts);
  if (typeName) {
    return { typeName };
  }

  return { schema: typeToOpenApiSchema(type, checker, new Set<string>(), ts) };
}

function extractNamedResponseType(
  type: ts.Type,
  checker: ts.TypeChecker,
  ts: TypeScriptRuntime,
): string | undefined {
  const typeArguments = checker.getTypeArguments(type as ts.TypeReference);
  const firstTypeArgument = typeArguments[0];
  if (firstTypeArgument) {
    return extractNamedType(firstTypeArgument, checker, ts);
  }

  return undefined;
}

/**
 * True for an instantiated generic such as `Page<Note>` or `Box<Note>`. The name alone
 * (`Page`) would resolve to the unbound generic, so these are expanded inline instead.
 */
function isGenericInstantiation(type: ts.Type, checker: ts.TypeChecker, ts: TypeScriptRuntime) {
  if (type.aliasTypeArguments?.length) {
    return true;
  }

  const objectType = type as ts.ObjectType;
  return Boolean(
    type.flags & ts.TypeFlags.Object &&
    objectType.objectFlags & ts.ObjectFlags.Reference &&
    checker.getTypeArguments(type as ts.TypeReference).length > 0,
  );
}

function extractNamedType(
  type: ts.Type,
  checker: ts.TypeChecker,
  ts: TypeScriptRuntime,
): string | undefined {
  if (checker.isArrayType(type) || checker.isTupleType(type)) {
    const elementType = checker.getTypeArguments(type as ts.TypeReference)[0];
    const elementName = elementType ? extractNamedType(elementType, checker, ts) : undefined;
    return elementName ? `${elementName}[]` : undefined;
  }

  if (isGenericInstantiation(type, checker, ts)) {
    return undefined;
  }

  const aliasName = type.aliasSymbol?.getName();
  if (aliasName && aliasName !== "__type" && !isIgnoredRuntimeType(aliasName)) {
    return aliasName;
  }

  const symbolName = type.getSymbol()?.getName();
  if (
    symbolName &&
    symbolName !== "__type" &&
    !symbolName.startsWith("__object") &&
    !isIgnoredRuntimeType(symbolName)
  ) {
    return symbolName;
  }

  return undefined;
}

function typeToOpenApiSchema(
  type: ts.Type,
  checker: ts.TypeChecker,
  seen: Set<string>,
  ts: TypeScriptRuntime,
): OpenApiSchemaLike {
  // Guard against recursive object types
  const seenKey = checker.typeToString(type);
  if (seen.has(seenKey)) {
    return { type: "object" };
  }
  seen.add(seenKey);

  try {
    if (type.isStringLiteral()) {
      return { type: "string", enum: [type.value] };
    }
    if (type.isNumberLiteral()) {
      return { type: "number", enum: [type.value] };
    }
    if (type.flags & ts.TypeFlags.BooleanLiteral) {
      return {
        type: "boolean",
        enum: [checker.typeToString(type) === "true"],
      };
    }
    if (type.flags & ts.TypeFlags.TemplateLiteral) {
      return { type: "string" };
    }
    if (type.flags & ts.TypeFlags.StringLike) {
      return { type: "string" };
    }
    if (type.flags & ts.TypeFlags.NumberLike) {
      return { type: "number" };
    }
    if (type.flags & ts.TypeFlags.BooleanLike) {
      return { type: "boolean" };
    }
    if (type.flags & ts.TypeFlags.Null) {
      return { type: "null" };
    }

    if (type.isUnion()) {
      const nullable = type.types.some((member) => member.flags & ts.TypeFlags.Null);
      const nonNullTypes = type.types.filter((member) => !(member.flags & ts.TypeFlags.Null));
      const soleNonNullType = nonNullTypes[0];
      if (nullable && soleNonNullType && nonNullTypes.length === 1) {
        return {
          ...typeToOpenApiSchema(soleNonNullType, checker, seen, ts),
          nullable: true,
        };
      }

      return {
        oneOf: nonNullTypes.map((member) => typeToOpenApiSchema(member, checker, seen, ts)),
      };
    }

    if (checker.isTupleType(type)) {
      const itemTypes = checker.getTypeArguments(type as ts.TypeReference);
      return {
        type: "array",
        prefixItems: itemTypes.map((itemType) => typeToOpenApiSchema(itemType, checker, seen, ts)),
        items: false,
        minItems: itemTypes.length,
        maxItems: itemTypes.length,
      };
    }

    if (checker.isArrayType(type)) {
      const elementType = checker.getTypeArguments(type as ts.TypeReference)[0];
      return {
        type: "array",
        items: elementType
          ? typeToOpenApiSchema(elementType, checker, seen, ts)
          : { type: "object" },
      };
    }

    const properties = checker.getPropertiesOfType(type);
    if (properties.length > 0) {
      const schemaProperties: Record<string, OpenApiSchemaLike> = {};
      const required: string[] = [];

      properties.forEach((property) => {
        const propertyDeclaration = property.valueDeclaration || property.declarations?.[0];
        if (!propertyDeclaration) {
          return;
        }

        const propertyType = checker.getTypeOfSymbolAtLocation(property, propertyDeclaration);
        schemaProperties[property.getName()] = typeToOpenApiSchema(propertyType, checker, seen, ts);
        if (!(property.flags & ts.SymbolFlags.Optional)) {
          required.push(property.getName());
        }
      });

      return required.length > 0
        ? {
            type: "object",
            properties: schemaProperties,
            required,
          }
        : {
            type: "object",
            properties: schemaProperties,
          };
    }

    const stringIndexType = type.getStringIndexType();
    if (stringIndexType) {
      return {
        type: "object",
        additionalProperties: typeToOpenApiSchema(stringIndexType, checker, seen, ts),
      };
    }

    return { type: "object" };
  } finally {
    seen.delete(seenKey);
  }
}

function unwrapPromiseType(type: ts.Type, checker: ts.TypeChecker): ts.Type {
  const symbolName = type.getSymbol()?.getName();
  if (symbolName === "Promise") {
    const typeArguments = checker.getTypeArguments(type as ts.TypeReference);
    if (typeArguments[0]) {
      return typeArguments[0];
    }
  }

  return type;
}

function dedupeResponses(responses: InferredResponseDefinition[]): InferredResponseDefinition[] {
  const seenKeys = new Set<string>();
  return responses.filter((response) => {
    const key = [
      response.statusCode || "",
      response.typeName || "",
      response.itemTypeName || "",
      response.contentType || "",
      response.schema ? JSON.stringify(response.schema) : "",
    ].join("|");

    if (seenKeys.has(key)) {
      return false;
    }

    seenKeys.add(key);
    return true;
  });
}

function isIgnoredRuntimeType(typeName: string): boolean {
  return typeName === "Promise" || typeName === "Response" || typeName === "NextResponse";
}

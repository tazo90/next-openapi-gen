import * as t from "@babel/types";

import type { Diagnostic, OpenApiSchema } from "../../shared/types.js";
import { isZodBindingName, type ZodLocalNames } from "./compat.js";
import { applyNullableWrapper } from "./nullability.js";
import { applyZodStringFormat } from "./string-formats.js";

// Broader detection for binary payloads passed to `z.custom<T>()`: matches common runtime
// types people annotate uploaded bytes with. We treat them all as `string` + `format: binary`
// so multipart/binary routes get useful schemas without manual overrides.
const BINARY_CUSTOM_TYPES = new Set([
  "File",
  "Blob",
  "Buffer",
  "ArrayBuffer",
  "Uint8Array",
  "ReadableStream",
]);

type ProcessableZodNode = t.Expression | t.SpreadElement;
type ProcessZodNode = (node: ProcessableZodNode) => OpenApiSchema;
export type PrimitiveHelperContext = {
  processNode: ProcessZodNode;
  processObject: (node: t.CallExpression) => OpenApiSchema;
  ensureSchema: (schemaName: string) => void;
  getReferenceSchema: (schemaName: string) => OpenApiSchema;
  resolveEnumValues?: (name: string) => (string | number)[] | null;
  /** Values of `X.options` (another Zod enum) or `Object.keys(X)` / `Object.values(X)`. */
  resolveEnumExpression?: (node: t.Expression) => (string | number)[] | null;
  /** Resolve an identifier referring to a simple `const x = ...` literal. */
  resolveLiteralValue?: (name: string) => string | number | boolean | null | undefined;
  /** Resolve an identifier referring to a `const x = [..] as const` literal array. */
  resolveConstArrayValues?: (name: string) => (string | number)[] | null;
  /** Resolve an identifier referring to a `z.object({...})` (or equivalent) call. */
  resolveObjectSchemaNode?: (name: string) => t.CallExpression | null;
  /** The converted schema a `#/components/schemas/<name>` reference points to. */
  getComponentSchema?: (componentName: string) => OpenApiSchema | null;
  addDiagnostic?: (diagnostic: Diagnostic) => void;
  /** The local Zod namespace binding(s) of the current file — defaults to `"z"`. */
  zodLocalName?: ZodLocalNames;
};

function isProcessableZodNode(
  node:
    | t.ArrayExpression["elements"][number]
    | t.CallExpression["arguments"][number]
    | null
    | undefined,
): node is ProcessableZodNode {
  return !!node && !t.isArgumentPlaceholder(node);
}

function addUnresolvedEnumDiagnostic(
  context: PrimitiveHelperContext,
  zodType: string,
  name: string | undefined,
): void {
  context.addDiagnostic?.({
    code: "unresolved-zod-enum",
    severity: "warning",
    message: name
      ? `Unable to resolve values for ${zodType} identifier "${name}"; approximated as a string schema.`
      : `Unable to resolve values for ${zodType}; approximated as a string schema.`,
    ...(name ? { metadata: { name } } : {}),
  });
}

/**
 * Values of an inline `z.enum([...])` array. Spreads of named const arrays are resolved;
 * any other non-literal element makes the whole array unresolved.
 */
function readEnumArrayValues(
  array: t.ArrayExpression,
  context: PrimitiveHelperContext,
): { values: (string | number)[] } | { unresolved: string | undefined } {
  const values: (string | number)[] = [];
  for (const element of array.elements) {
    if (t.isStringLiteral(element) || t.isNumericLiteral(element)) {
      values.push(element.value);
    } else if (t.isIdentifier(element)) {
      const value = context.resolveLiteralValue?.(element.name);
      if (typeof value !== "string" && typeof value !== "number") {
        return { unresolved: element.name };
      }
      values.push(value);
    } else if (t.isSpreadElement(element) && t.isIdentifier(element.argument)) {
      const spread = context.resolveEnumValues?.(element.argument.name);
      if (!spread) return { unresolved: element.argument.name };
      values.push(...spread);
    } else if (t.isSpreadElement(element)) {
      const spread = context.resolveEnumExpression?.(element.argument);
      if (!spread) return { unresolved: undefined };
      values.push(...spread);
    } else {
      return { unresolved: undefined };
    }
  }
  return { values };
}

type LiteralPrimitive = string | number | boolean | null;

/**
 * Reads a literal value written directly in source, including signed numbers
 * (`-1` and `+1` parse as a `UnaryExpression` around a `NumericLiteral`).
 */
function readLiteralPrimitive(node: t.Node | null | undefined): LiteralPrimitive | undefined {
  if (t.isStringLiteral(node) || t.isNumericLiteral(node) || t.isBooleanLiteral(node)) {
    return node.value;
  }
  if (t.isNullLiteral(node)) {
    return null;
  }
  if (
    t.isUnaryExpression(node) &&
    (node.operator === "-" || node.operator === "+") &&
    t.isNumericLiteral(node.argument)
  ) {
    return node.operator === "-" ? -node.argument.value : node.argument.value;
  }
  return undefined;
}

function literalPrimitiveType(value: LiteralPrimitive): string {
  if (value === null) return "null";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

/**
 * Schema for a set of literal values. `type` is set only when every non-null
 * value shares one type (integers and other numbers together are `number`);
 * `null` next to that type keeps it, as before. Mixed primitive types get no
 * `type`, since any single one would reject the other values.
 */
function literalValuesSchema(values: LiteralPrimitive[]): OpenApiSchema {
  const types = new Set(
    values.filter((value) => value !== null).map((value) => literalPrimitiveType(value)),
  );
  if (types.size === 2 && types.has("integer") && types.has("number")) {
    types.delete("integer");
  }
  if (types.size === 0) {
    return { type: "null", enum: values };
  }
  if (types.size === 1) {
    return { type: [...types][0], enum: values };
  }
  return { enum: values };
}

export function processZodLiteral(
  node: t.CallExpression,
  context?: PrimitiveHelperContext,
): OpenApiSchema {
  if (node.arguments.length === 0) {
    return { type: "string" };
  }

  const arg = node.arguments[0];

  const value = readLiteralPrimitive(arg);
  if (value !== undefined) {
    return literalValuesSchema([value]);
  }
  if (t.isArrayExpression(arg)) {
    const enumValues = arg.elements.flatMap((element) => {
      const elementValue = readLiteralPrimitive(element);
      return elementValue === undefined ? [] : [elementValue];
    });
    if (enumValues.length > 0) {
      return literalValuesSchema(enumValues);
    }
  }
  // Unwrap `as const` / `satisfies` wrappers
  if (t.isTSAsExpression(arg) || t.isTSSatisfiesExpression(arg)) {
    return processZodLiteral(
      { ...node, arguments: [arg.expression, ...node.arguments.slice(1)] },
      context,
    );
  }
  if (t.isIdentifier(arg) && context?.resolveLiteralValue) {
    const value = context.resolveLiteralValue(arg.name);
    if (typeof value === "string") return { type: "string", enum: [value] };
    if (typeof value === "number")
      return { type: Number.isInteger(value) ? "integer" : "number", enum: [value] };
    if (typeof value === "boolean") return { type: "boolean", enum: [value] };
    if (value === null) return { type: "null", enum: [null] };
  }

  return { type: "string" };
}

/**
 * Resolve the `[ ... ]` array of schemas for `z.union([...])`, `z.discriminatedUnion(x, [...])`
 * or `z.tuple([...])`. Unwraps `as const` / `satisfies` wrappers. Identifier-to-literal-array
 * resolution is handled separately by the callers via `resolveConstArrayValues` so enums
 * can be emitted instead of `oneOf`.
 */
function resolveArrayOfSchemas(arg: t.Node | null | undefined): t.ArrayExpression | null {
  if (!arg) return null;
  if (t.isArrayExpression(arg)) return arg;
  if (t.isTSAsExpression(arg) || t.isTSSatisfiesExpression(arg)) {
    return resolveArrayOfSchemas(arg.expression);
  }
  return null;
}

export function processZodDiscriminatedUnion(
  node: t.CallExpression,
  processNode: ProcessZodNode,
  context?: PrimitiveHelperContext,
): OpenApiSchema {
  if (node.arguments.length < 2) {
    addMalformedDiscriminatedUnionDiagnostic(context, "expected discriminator and variants");
    return { type: "object" };
  }

  let discriminator = "";
  const first = node.arguments[0];
  if (t.isStringLiteral(first)) {
    discriminator = first.value;
  } else if (t.isIdentifier(first) && context?.resolveLiteralValue) {
    const val = context.resolveLiteralValue(first.name);
    if (typeof val === "string") discriminator = val;
  }
  if (!discriminator) {
    addMalformedDiscriminatedUnionDiagnostic(context, "discriminator must resolve to a string");
  }

  const schemasArray = resolveArrayOfSchemas(node.arguments[1]);
  if (!schemasArray) {
    addMalformedDiscriminatedUnionDiagnostic(context, "variants must be an inline array");
    return { type: "object" };
  }

  const schemas = schemasArray.elements
    .filter(isProcessableZodNode)
    .map((element) => processNode(element));

  if (schemas.length === 0) {
    addMalformedDiscriminatedUnionDiagnostic(context, "variants array must not be empty");
    return { type: "object" };
  }

  if (!discriminator) {
    return {
      type: "object",
      oneOf: schemas,
    };
  }

  // Build a discriminator.mapping by extracting each variant's literal discriminator value
  // from its `properties[discriminator].enum`. When the variant is emitted as `$ref`, point
  // the mapping entry at the ref; otherwise skip (inline schemas don't round-trip via mapping).
  // A `$ref` carries no properties of its own, so the literal is read from the component it
  // points to. Without a mapping, the values default to the component names.
  const mapping: Record<string, string> = {};
  for (const variant of schemas) {
    const variantRef = extractRefFromSchema(variant);
    if (!variantRef) continue;
    const componentName = variantRef.slice(variantRef.lastIndexOf("/") + 1);
    const literal =
      extractDiscriminatorLiteral(variant, discriminator) ??
      extractDiscriminatorLiteral(
        context?.getComponentSchema?.(componentName) ?? {},
        discriminator,
      );
    if (typeof literal === "string") {
      mapping[literal] = variantRef;
    }
  }

  const discriminatorObj: { propertyName: string; mapping?: Record<string, string> } = {
    propertyName: discriminator,
  };
  if (Object.keys(mapping).length > 0) {
    discriminatorObj.mapping = mapping;
  }

  return {
    type: "object",
    discriminator: discriminatorObj,
    oneOf: schemas,
  };
}

function addMalformedDiscriminatedUnionDiagnostic(
  context: PrimitiveHelperContext | undefined,
  reason: string,
): void {
  context?.addDiagnostic?.({
    code: "malformed-zod-discriminated-union",
    severity: "warning",
    message: `Malformed z.discriminatedUnion() was approximated as an object schema: ${reason}.`,
    metadata: { reason },
  });
}

function extractRefFromSchema(schema: OpenApiSchema): string | undefined {
  const maybeRef = (schema as { $ref?: string }).$ref;
  if (typeof maybeRef === "string") {
    return maybeRef;
  }
  const allOf = (schema as { allOf?: Array<{ $ref?: string }> }).allOf;
  if (Array.isArray(allOf) && allOf.length === 1 && typeof allOf[0]?.$ref === "string") {
    return allOf[0].$ref;
  }
  return undefined;
}

function extractDiscriminatorLiteral(
  schema: OpenApiSchema,
  propertyName: string,
): string | undefined {
  const properties = (schema as { properties?: Record<string, { enum?: unknown[] }> }).properties;
  const enumValues = properties?.[propertyName]?.enum;
  if (Array.isArray(enumValues) && enumValues.length === 1 && typeof enumValues[0] === "string") {
    return enumValues[0];
  }
  return undefined;
}

export function processZodTuple(
  node: t.CallExpression,
  processNode: ProcessZodNode,
  context?: PrimitiveHelperContext,
): OpenApiSchema {
  if (node.arguments.length === 0) {
    return { type: "array", items: { type: "string" } };
  }

  const arrayExpr = resolveArrayOfSchemas(node.arguments[0]);
  if (!arrayExpr) {
    // Identifier pointing at a literal tuple: `const Pair = ["a", 1] as const`.
    if (t.isIdentifier(node.arguments[0]) && context?.resolveConstArrayValues) {
      const values = context.resolveConstArrayValues(node.arguments[0].name);
      if (values && values.length > 0) {
        const prefixItems: OpenApiSchema[] = values.map((value) =>
          typeof value === "number"
            ? { type: Number.isInteger(value) ? "integer" : "number", enum: [value] }
            : { type: "string", enum: [value] },
        );
        return {
          type: "array",
          prefixItems,
          items: false,
          minItems: prefixItems.length,
          maxItems: prefixItems.length,
        };
      }
    }
    return { type: "array", items: { type: "string" } };
  }

  const tupleItems = arrayExpr.elements
    .filter(isProcessableZodNode)
    .map((element) => processNode(element));

  // `z.tuple([a, b], rest)` — same open-ended shape as `z.tuple([a, b]).rest(rest)`.
  const restArgument = node.arguments[1];
  if (isProcessableZodNode(restArgument)) {
    return {
      type: "array",
      prefixItems: tupleItems,
      items: processNode(restArgument),
      ...(tupleItems.length > 0 ? { minItems: tupleItems.length } : {}),
    };
  }

  return {
    type: "array",
    prefixItems: tupleItems,
    items: false,
    ...(tupleItems.length > 0
      ? {
          minItems: tupleItems.length,
          maxItems: tupleItems.length,
        }
      : {}),
  };
}

export function processZodIntersection(
  node: t.CallExpression,
  processNode: ProcessZodNode,
): OpenApiSchema {
  if (node.arguments.length < 2) {
    return { type: "object" };
  }

  const [firstArgument, secondArgument] = node.arguments;
  if (!isProcessableZodNode(firstArgument) || !isProcessableZodNode(secondArgument)) {
    return { type: "object" };
  }

  return {
    allOf: [processNode(firstArgument), processNode(secondArgument)],
  };
}

function isZodHelperCall(
  node: t.Node,
  helperName: string,
  zodLocalName: ZodLocalNames = "z",
): boolean {
  return (
    t.isCallExpression(node) &&
    t.isMemberExpression(node.callee) &&
    t.isIdentifier(node.callee.object) &&
    isZodLocalBinding(node.callee.object.name, zodLocalName) &&
    t.isIdentifier(node.callee.property) &&
    node.callee.property.name === helperName
  );
}

export function isUndefinedBranchNode(node: t.Node, zodLocalName: ZodLocalNames = "z"): boolean {
  return (
    isZodHelperCall(node, "undefined", zodLocalName) || isZodHelperCall(node, "void", zodLocalName)
  );
}

export function isNullBranchNode(node: t.Node, zodLocalName: ZodLocalNames = "z"): boolean {
  return isZodHelperCall(node, "null", zodLocalName);
}

export function isOptionalUnionCall(
  node: t.CallExpression,
  zodLocalName: ZodLocalNames = "z",
): boolean {
  if (!isZodHelperCall(node, "union", zodLocalName) || node.arguments.length === 0) {
    return false;
  }

  const arrayExpr = resolveArrayOfSchemas(node.arguments[0]);
  if (!arrayExpr) {
    return false;
  }

  return arrayExpr.elements.some(
    (element) => isProcessableZodNode(element) && isUndefinedBranchNode(element, zodLocalName),
  );
}

export function processZodUnion(
  node: t.CallExpression,
  processNode: ProcessZodNode,
  context?: PrimitiveHelperContext,
): OpenApiSchema {
  if (node.arguments.length === 0) {
    return { type: "object" };
  }

  const arrayExpr = resolveArrayOfSchemas(node.arguments[0]);
  if (!arrayExpr) {
    // Identifier resolving to a literal-only array becomes an `enum`.
    if (t.isIdentifier(node.arguments[0]) && context?.resolveConstArrayValues) {
      const values = context.resolveConstArrayValues(node.arguments[0].name);
      if (values && values.length > 0) {
        const type =
          typeof values[0] === "number"
            ? Number.isInteger(values[0])
              ? "integer"
              : "number"
            : "string";
        return { type, enum: values };
      }
    }
    return { type: "object" };
  }

  const zodLocalName = context?.zodLocalName ?? "z";
  const valueElements = arrayExpr.elements.filter(
    (element) =>
      isProcessableZodNode(element) &&
      !isUndefinedBranchNode(element, zodLocalName) &&
      !isNullBranchNode(element, zodLocalName),
  );
  const hasNullBranch = arrayExpr.elements.some(
    (element) => isProcessableZodNode(element) && isNullBranchNode(element, zodLocalName),
  );

  if (valueElements.length === 1) {
    const baseSchema = processNode(valueElements[0]!);
    if (hasNullBranch) {
      return applyNullableWrapper(baseSchema);
    }
    return baseSchema;
  }

  const unionItems = arrayExpr.elements
    .filter(isProcessableZodNode)
    .filter((element) => !isUndefinedBranchNode(element, zodLocalName))
    .map((element) => processNode(element));

  if (unionItems.length === 2) {
    const isNullable = unionItems.some(
      (item) =>
        item.type === "null" || (item.enum && item.enum.length === 1 && item.enum[0] === null),
    );

    if (isNullable) {
      const nonNullItem = unionItems.find(
        (item) =>
          item.type !== "null" && !(item.enum && item.enum.length === 1 && item.enum[0] === null),
      );

      if (nonNullItem) {
        return {
          ...nonNullItem,
          nullable: true,
        };
      }
    }
  }

  const firstUnionItem = unionItems[0];
  const allSameType =
    !!firstUnionItem && unionItems.every((item) => item.type === firstUnionItem.type && item.enum);

  if (allSameType) {
    return {
      type: firstUnionItem.type,
      enum: unionItems.flatMap((item) => item.enum || []),
    };
  }

  return {
    anyOf: unionItems,
  };
}

export { applyNullableWrapper };

function isZodLocalBinding(name: string, zodLocalName: ZodLocalNames = "z"): boolean {
  return isZodBindingName(name, zodLocalName);
}

function isZodFunctionalWrapper(
  node: t.CallExpression,
  methodName: "optional" | "exactOptional" | "nullable" | "nullish",
  zodLocalName: ZodLocalNames = "z",
): boolean {
  if (!t.isMemberExpression(node.callee) || !t.isIdentifier(node.callee.property)) {
    return false;
  }
  if (node.callee.property.name !== methodName) {
    return false;
  }
  const object = node.callee.object;
  return t.isIdentifier(object) && isZodLocalBinding(object.name, zodLocalName);
}

export function extractDescriptionFromArguments(node: t.CallExpression): string | null {
  if (
    t.isMemberExpression(node.callee) &&
    t.isIdentifier(node.callee.property) &&
    node.callee.property.name === "describe" &&
    node.arguments.length > 0 &&
    t.isStringLiteral(node.arguments[0])
  ) {
    return node.arguments[0].value;
  }

  if (t.isMemberExpression(node.callee) && t.isCallExpression(node.callee.object)) {
    return extractDescriptionFromArguments(node.callee.object);
  }

  return null;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function hasOptionalMethod(
  node: t.CallExpression,
  zodLocalName: ZodLocalNames = "z",
): boolean {
  if (!t.isCallExpression(node)) {
    return false;
  }

  if (isZodFunctionalWrapper(node, "optional", zodLocalName)) {
    return true;
  }
  if (isZodFunctionalWrapper(node, "exactOptional", zodLocalName)) {
    return true;
  }
  if (isZodFunctionalWrapper(node, "nullish", zodLocalName)) {
    return true;
  }

  if (
    t.isMemberExpression(node.callee) &&
    t.isIdentifier(node.callee.property) &&
    (node.callee.property.name === "optional" ||
      node.callee.property.name === "exactOptional" ||
      node.callee.property.name === "nullish")
  ) {
    return true;
  }

  if (t.isMemberExpression(node.callee) && t.isCallExpression(node.callee.object)) {
    return hasOptionalMethod(node.callee.object, zodLocalName);
  }

  return false;
}

export function isOptionalCall(node: t.CallExpression, zodLocalName: ZodLocalNames = "z"): boolean {
  if (
    isZodFunctionalWrapper(node, "optional", zodLocalName) ||
    isZodFunctionalWrapper(node, "exactOptional", zodLocalName)
  ) {
    return true;
  }

  if (
    t.isCallExpression(node) &&
    t.isMemberExpression(node.callee) &&
    t.isIdentifier(node.callee.property) &&
    (node.callee.property.name === "optional" || node.callee.property.name === "exactOptional")
  ) {
    return true;
  }

  if (
    t.isCallExpression(node) &&
    t.isMemberExpression(node.callee) &&
    t.isCallExpression(node.callee.object)
  ) {
    return hasOptionalMethod(node, zodLocalName);
  }

  return false;
}

function getZodCalleePath(
  node: t.CallExpression,
  zodLocalName: ZodLocalNames = "z",
): string[] | null {
  if (!t.isMemberExpression(node.callee) || !t.isIdentifier(node.callee.property)) {
    return null;
  }

  const path = [node.callee.property.name];
  let currentObject: t.Node = node.callee.object;

  while (t.isMemberExpression(currentObject)) {
    if (!t.isIdentifier(currentObject.property)) {
      return null;
    }

    path.unshift(currentObject.property.name);
    currentObject = currentObject.object;
  }

  if (!t.isIdentifier(currentObject) || !isZodBindingName(currentObject.name, zodLocalName)) {
    return null;
  }

  return path;
}

export function processZodPrimitiveNode(
  node: t.CallExpression,
  context: PrimitiveHelperContext,
): OpenApiSchema {
  if (t.isMemberExpression(node.callee) && t.isCallExpression(node.callee.object)) {
    const schema = processZodPrimitiveNode(node.callee.object, context);
    const description = extractDescriptionFromArguments(node);
    if (description) {
      schema.description = description;
    }
    return schema;
  }

  const zodCalleePath = getZodCalleePath(node, context.zodLocalName);
  if (!zodCalleePath) {
    return { type: "string" };
  }

  const zodType = zodCalleePath.join(".");
  let schema: OpenApiSchema = {};

  switch (zodType) {
    case "string":
      schema = { type: "string" };
      break;
    case "number":
      schema = { type: "number" };
      break;
    case "float32":
      schema = { type: "number", format: "float" };
      break;
    case "float64":
      schema = { type: "number", format: "double" };
      break;
    case "int":
      schema = { type: "integer" };
      break;
    case "int32":
      schema = { type: "integer", format: "int32" };
      break;
    case "int64":
      schema = { type: "integer", format: "int64" };
      break;
    case "uint32":
      schema = { type: "integer", minimum: 0, maximum: 4294967295 };
      break;
    case "uint64":
      schema = { type: "integer", format: "int64", minimum: 0 };
      break;
    case "boolean":
    case "stringbool":
      schema = { type: "boolean" };
      break;
    case "date":
      schema = { type: "string", format: "date-time" };
      break;
    case "bigint":
      schema = { type: "integer", format: "int64" };
      break;
    case "email":
    case "url":
    case "uri":
    case "uuid":
    case "uuidv4":
    case "uuidv6":
    case "uuidv7":
    case "guid":
    case "cuid":
    case "cuid2":
    case "ulid":
    case "nanoid":
    case "xid":
    case "ksuid":
    case "jwt":
    case "hostname":
    case "httpUrl":
    case "hex":
    case "hash":
    case "base64":
    case "base64url":
    case "emoji":
    case "ip":
    case "cidr":
    case "cidrv4":
    case "cidrv6":
    case "e164":
    case "datetime":
    case "time":
    case "iso.datetime":
    case "iso.date":
    case "iso.time":
    case "iso.duration":
    case "ipv4":
    case "ipv6":
      schema = applyZodStringFormat({ type: "string" }, zodType);
      break;
    case "any":
    case "unknown":
    case "json":
      // Truly any / unknown — an empty schema accepts anything. Emit {} rather than
      // `{ type: "object" }` so we don't pin the type for free-form values.
      schema = {};
      break;
    case "symbol":
      schema = { type: "string" };
      break;
    case "null":
    case "undefined":
      schema = { type: "null" };
      break;
    case "void":
      // Zod's `z.void()` ≈ `undefined`; callers that downgrade to OAS 3.0 will
      // normalize this to `{ not: {} }` or drop it.
      schema = { type: "null" };
      break;
    case "never":
      // `never` — no value is valid. JSON Schema: `{ not: {} }`.
      schema = { not: {} };
      break;
    case "nan":
      schema = { type: "number" };
      break;
    case "file":
      schema = applyZodStringFormat({ type: "string" }, "binary");
      break;
    case "instanceof": {
      // Map known host objects to their canonical wire representation.
      //  - File/Blob → base64/binary upload
      //  - Date      → RFC 3339 date-time string
      //  - RegExp/URL/URLSearchParams → plain string
      const firstArg = node.arguments[0];
      if (firstArg && t.isIdentifier(firstArg)) {
        switch (firstArg.name) {
          case "Date":
            schema = { type: "string", format: "date-time" };
            break;
          case "RegExp":
          case "URL":
          case "URLSearchParams":
            schema = { type: "string" };
            break;
          default:
            schema = BINARY_CUSTOM_TYPES.has(firstArg.name)
              ? applyZodStringFormat({ type: "string" }, "binary")
              : {};
        }
      } else {
        schema = {};
      }
      break;
    }
    case "promise": {
      // `z.promise(T)` is represented as `T` for wire-level OpenAPI (promises aren't
      // transmittable, but we describe the resolved value).
      if (node.arguments.length > 0 && isProcessableZodNode(node.arguments[0])) {
        schema = context.processNode(node.arguments[0]);
      } else {
        schema = {};
      }
      break;
    }
    case "function":
      // Functions can't be transported over the wire; emit an empty schema.
      schema = {};
      break;
    case "preprocess":
    case "pipeline": {
      // `z.preprocess(fn, schema)` & `z.pipeline(a, b)` — describe the target schema.
      const targetIndex = zodType === "preprocess" ? 1 : node.arguments.length - 1;
      const target = node.arguments[targetIndex];
      if (target && isProcessableZodNode(target)) {
        schema = context.processNode(target);
      } else {
        schema = {};
      }
      break;
    }
    case "pipe":
    case "codec": {
      const target = node.arguments[node.arguments.length - 1];
      if (target && isProcessableZodNode(target)) {
        schema = context.processNode(target);
      } else {
        schema = {};
      }
      break;
    }
    case "lazy": {
      // `z.lazy(() => Schema)` — unwrap the body expression so the reference is followed.
      const arrow = node.arguments[0];
      if (arrow && (t.isArrowFunctionExpression(arrow) || t.isFunctionExpression(arrow))) {
        const body = arrow.body;
        if (t.isExpression(body) && isProcessableZodNode(body)) {
          schema = context.processNode(body);
        } else {
          schema = {};
        }
      } else {
        schema = {};
      }
      break;
    }
    case "array": {
      if (node.arguments.length === 0) {
        schema = { type: "array" };
        break;
      }
      let itemsType: OpenApiSchema = { type: "string" };
      const firstArgument = node.arguments[0];
      if (t.isIdentifier(firstArgument)) {
        const schemaName = firstArgument.name;
        context.ensureSchema(schemaName);
        itemsType = context.getReferenceSchema(schemaName);
      } else if (isProcessableZodNode(firstArgument)) {
        itemsType = context.processNode(firstArgument);
      }
      schema = { type: "array", items: itemsType };
      break;
    }
    case "nativeEnum":
    case "enum": {
      let enumArgument = node.arguments[0];
      while (t.isTSAsExpression(enumArgument) || t.isTSSatisfiesExpression(enumArgument)) {
        enumArgument = enumArgument.expression;
      }
      const expressionValues =
        t.isMemberExpression(enumArgument) || t.isCallExpression(enumArgument)
          ? context.resolveEnumExpression?.(enumArgument)
          : undefined;
      if (expressionValues && expressionValues.length > 0) {
        schema = {
          type: typeof expressionValues[0] === "number" ? "number" : "string",
          enum: expressionValues,
        };
      } else if (t.isMemberExpression(enumArgument) || t.isCallExpression(enumArgument)) {
        addUnresolvedEnumDiagnostic(context, zodType, undefined);
        schema = { type: "string" };
      } else if (node.arguments.length > 0 && t.isArrayExpression(node.arguments[0])) {
        const read = readEnumArrayValues(node.arguments[0], context);
        if ("values" in read && read.values.length > 0) {
          schema = {
            type: typeof read.values[0] === "number" ? "number" : "string",
            enum: read.values,
          };
        } else {
          if ("unresolved" in read) addUnresolvedEnumDiagnostic(context, zodType, read.unresolved);
          schema = { type: "string" };
        }
      } else if (node.arguments.length > 0 && t.isObjectExpression(node.arguments[0])) {
        const enumValues: Array<string | number> = [];
        node.arguments[0].properties.forEach((prop) => {
          if (t.isObjectProperty(prop) && t.isStringLiteral(prop.value)) {
            enumValues.push(prop.value.value);
          } else if (t.isObjectProperty(prop) && t.isNumericLiteral(prop.value)) {
            enumValues.push(prop.value.value);
          }
        });
        const firstValue = enumValues[0];
        schema =
          enumValues.length > 0
            ? {
                type: typeof firstValue === "number" ? "number" : "string",
                enum: enumValues,
              }
            : { type: "string" };
      } else if (
        node.arguments.length > 0 &&
        t.isIdentifier(node.arguments[0]) &&
        context.resolveEnumValues
      ) {
        const resolved = context.resolveEnumValues(node.arguments[0].name);
        if (resolved && resolved.length > 0) {
          const valueType = typeof resolved[0] === "number" ? "number" : "string";
          schema = { type: valueType, enum: resolved };
        } else {
          addUnresolvedEnumDiagnostic(context, zodType, node.arguments[0].name);
          schema = { type: "string" };
        }
      } else {
        if (node.arguments.length > 0 && t.isIdentifier(node.arguments[0])) {
          addUnresolvedEnumDiagnostic(context, zodType, node.arguments[0].name);
        }
        schema = { type: "string" };
      }
      break;
    }
    case "partialRecord":
    case "record": {
      // Zod 4: `z.record(keyType, valueType)` — keep propertyNames + additionalProperties.
      // Zod 3 / single-arg form: `z.record(valueType)`.
      let valueType: OpenApiSchema = { type: "string" };
      let propertyNames: OpenApiSchema | undefined;
      if (node.arguments.length >= 2) {
        const keyArg = node.arguments[0];
        const valueArg = node.arguments[1];
        if (isProcessableZodNode(keyArg)) propertyNames = context.processNode(keyArg);
        if (isProcessableZodNode(valueArg)) valueType = context.processNode(valueArg);
      } else if (node.arguments.length === 1) {
        const firstArgument = node.arguments[0];
        if (isProcessableZodNode(firstArgument)) valueType = context.processNode(firstArgument);
      }
      schema = {
        type: "object",
        additionalProperties: valueType,
        ...(propertyNames ? { propertyNames } : {}),
      };
      break;
    }
    case "map": {
      // Zod 4: `z.map(keyType, valueType)` → object with additionalProperties (and optional
      // propertyNames) so typed maps do not fall back to `additionalProperties: true`.
      let mapValueType: OpenApiSchema | true = true;
      let mapKeyType: OpenApiSchema | undefined;
      if (node.arguments.length >= 2) {
        const keyArg = node.arguments[0];
        const valueArg = node.arguments[1];
        if (isProcessableZodNode(keyArg)) mapKeyType = context.processNode(keyArg);
        if (isProcessableZodNode(valueArg)) mapValueType = context.processNode(valueArg);
      } else if (node.arguments.length === 1) {
        const firstArgument = node.arguments[0];
        if (isProcessableZodNode(firstArgument)) mapValueType = context.processNode(firstArgument);
      }
      schema = {
        type: "object",
        additionalProperties: mapValueType,
        ...(mapKeyType ? { propertyNames: mapKeyType } : {}),
      };
      break;
    }
    case "set": {
      let setItemType: OpenApiSchema = { type: "string" };
      if (node.arguments.length > 0) {
        const firstArgument = node.arguments[0];
        if (isProcessableZodNode(firstArgument)) {
          setItemType = context.processNode(firstArgument);
        }
      }
      schema = {
        type: "array",
        items: setItemType,
        uniqueItems: true,
      };
      break;
    }
    case "strictObject":
    case "looseObject":
    case "object":
      schema = node.arguments.length > 0 ? context.processObject(node) : { type: "object" };
      if (zodType === "strictObject") {
        schema.additionalProperties = false;
      } else if (zodType === "looseObject") {
        schema.additionalProperties = true;
      }
      break;
    case "templateLiteral":
      schema = processZodTemplateLiteral(node, context);
      break;
    case "custom":
      schema = processZodCustom(node, context);
      break;
    default:
      schema = { type: "string" };
      break;
  }

  const description = extractDescriptionFromArguments(node);
  if (description) {
    schema.description = description;
  }

  return schema;
}

const CUSTOM_KEYWORD_TYPES: Partial<Record<t.TSType["type"], OpenApiSchema>> = {
  TSStringKeyword: { type: "string" },
  TSNumberKeyword: { type: "number" },
  TSBooleanKeyword: { type: "boolean" },
  TSBigIntKeyword: { type: "integer", format: "int64" },
  TSAnyKeyword: {},
  TSUnknownKeyword: {},
};

/**
 * `z.custom<T>(check)` carries no runtime shape. Map binary types and primitive keywords;
 * anything else becomes `{}` with a diagnostic instead of a guessed type.
 */
function processZodCustom(node: t.CallExpression, context: PrimitiveHelperContext): OpenApiSchema {
  const typeParam = node.typeParameters?.params[0];
  if (typeParam) {
    if (
      t.isTSTypeReference(typeParam) &&
      t.isIdentifier(typeParam.typeName) &&
      BINARY_CUSTOM_TYPES.has(typeParam.typeName.name)
    ) {
      return applyZodStringFormat({ type: "string" }, "binary");
    }
    const keywordSchema = CUSTOM_KEYWORD_TYPES[typeParam.type];
    if (keywordSchema) {
      return { ...keywordSchema };
    }
  }

  const typeName = typeParam ? describeTypeNode(typeParam) : undefined;
  context.addDiagnostic?.({
    code: "unresolved-zod-custom",
    severity: "warning",
    message: typeName
      ? `z.custom<${typeName}>() has no runtime shape; emitted an unconstrained schema ({}).`
      : "z.custom() has no runtime shape; emitted an unconstrained schema ({}).",
    metadata: {
      ...(typeName ? { name: typeName } : {}),
      ...(node.loc ? { line: node.loc.start.line } : {}),
      suggestedFix:
        "Add .meta({ type: ... }) or .describe(...) to document the value, or use a concrete Zod schema.",
    },
  });
  return {};
}

function describeTypeNode(node: t.TSType): string {
  if (t.isTSTypeReference(node)) {
    return describeEntityName(node.typeName);
  }
  return node.type
    .replace(/^TS/, "")
    .replace(/Keyword$|Type$/, "")
    .toLowerCase();
}

function describeEntityName(name: t.TSEntityName): string {
  if (t.isIdentifier(name)) return name.name;
  if (t.isTSQualifiedName(name)) return `${describeEntityName(name.left)}.${name.right.name}`;
  return "this";
}

function processZodTemplateLiteral(
  node: t.CallExpression,
  context: PrimitiveHelperContext,
): OpenApiSchema {
  const partsArg = node.arguments[0];
  if (!t.isArrayExpression(partsArg)) {
    return { type: "string" };
  }

  const parts = partsArg.elements.flatMap((element) => {
    if (!element || t.isSpreadElement(element)) {
      return [];
    }

    if (t.isStringLiteral(element) || t.isNumericLiteral(element)) {
      return [escapeRegExp(String(element.value))];
    }

    if (!t.isCallExpression(element)) {
      return [".+"];
    }

    const schema = context.processNode(element);
    if (Array.isArray(schema.enum) && schema.enum.length > 0) {
      return [`(?:${schema.enum.map((value) => escapeRegExp(String(value))).join("|")})`];
    }

    if (schema.type === "integer") {
      return ["-?\\d+"];
    }

    if (schema.type === "number") {
      return ["-?\\d+(?:\\.\\d+)?"];
    }

    if (schema.type === "boolean") {
      return ["(?:true|false)"];
    }

    return [".+"];
  });

  return parts.length > 0 ? { type: "string", pattern: `^${parts.join("")}$` } : { type: "string" };
}

import type * as ts from "typescript";

import {
  getLeadingJsDocPropertyOptions,
  mergePropertyOptions,
} from "../schema/typescript/helpers.js";
import { buildCheckerUnionSchema } from "./checker-union-schema.js";
import type { OpenAPIDefinition } from "./types.js";
import { isDateType } from "./typescript-adapter.js";
import type { TypeScriptRuntime } from "./typescript-runtime.js";

/**
 * Convert a checker type to a schema. `stack` holds the types currently being
 * expanded (not every type ever seen), so it only stops real recursion: a type used
 * by two sibling properties is expanded both times.
 */
export function checkerTypeToOpenApiSchema(
  type: ts.Type,
  checker: ts.TypeChecker,
  ts: TypeScriptRuntime,
  stack: Set<string> = new Set(),
): OpenAPIDefinition {
  if (isDateType(type, checker)) {
    return { type: "string", format: "date-time" };
  }

  const primitiveLikeFlags =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BooleanLiteral |
    ts.TypeFlags.TemplateLiteral |
    ts.TypeFlags.Null |
    ts.TypeFlags.Undefined;
  const apparentType = checker.getApparentType(type);
  if (
    !(type.flags & primitiveLikeFlags) &&
    apparentType !== type &&
    checker.getPropertiesOfType(apparentType).length > 0
  ) {
    type = apparentType;
  }

  // Primitives (string, number, boolean, null, etc.) cannot recurse; only object-like
  // types go on the stack.
  const tracked = !(
    type.flags &
    (primitiveLikeFlags |
      ts.TypeFlags.Any |
      ts.TypeFlags.Never |
      ts.TypeFlags.Unknown |
      ts.TypeFlags.Void)
  );
  const stackKey = checker.typeToString(type);
  if (tracked) {
    if (stack.has(stackKey)) {
      return { type: "object" };
    }
    stack.add(stackKey);
  }

  try {
    return convertCheckerType(type, checker, ts, stack);
  } finally {
    if (tracked) {
      stack.delete(stackKey);
    }
  }
}

function convertCheckerType(
  type: ts.Type,
  checker: ts.TypeChecker,
  ts: TypeScriptRuntime,
  stack: Set<string>,
): OpenAPIDefinition {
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
    // `undefined` / `void` only mark a property optional (`page?: number` is
    // `number | undefined` to the checker); `required` already carries that.
    const nullable = type.types.some((member) => member.flags & ts.TypeFlags.Null);
    const valueTypes = type.types.filter(
      (member) =>
        !(member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)),
    );
    return buildCheckerUnionSchema(
      valueTypes.map((member) => ({
        literal: member.isStringLiteral()
          ? { value: member.value }
          : member.isNumberLiteral()
            ? { value: member.value }
            : member.flags & ts.TypeFlags.BooleanLiteral
              ? { value: checker.typeToString(member) === "true" }
              : undefined,
        convert: () => checkerTypeToOpenApiSchema(member, checker, ts, stack),
      })),
      nullable,
    );
  }

  if (checker.isTupleType(type)) {
    const itemTypes = checker.getTypeArguments(type as ts.TypeReference);
    return {
      type: "array",
      prefixItems: itemTypes.map((itemType) =>
        checkerTypeToOpenApiSchema(itemType, checker, ts, stack),
      ),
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
        ? checkerTypeToOpenApiSchema(elementType, checker, ts, stack)
        : { type: "object" },
    };
  }

  const properties = checker.getPropertiesOfType(type);
  if (properties.length > 0) {
    const schemaProperties: Record<string, OpenAPIDefinition> = {};
    const required: string[] = [];

    properties.forEach((property) => {
      const propertyDeclaration = property.valueDeclaration || property.declarations?.[0];
      if (!propertyDeclaration) {
        return;
      }

      const propertyType = checker.getTypeOfSymbolAtLocation(property, propertyDeclaration);
      schemaProperties[property.getName()] = mergePropertyOptions(
        checkerTypeToOpenApiSchema(propertyType, checker, ts, stack),
        getLeadingJsDocPropertyOptions(
          propertyDeclaration.getSourceFile().text,
          propertyDeclaration.pos,
        ),
      );
      if (!(property.flags & ts.SymbolFlags.Optional)) {
        required.push(property.getName());
      }
    });

    return required.length > 0
      ? { type: "object", properties: schemaProperties, required }
      : { type: "object", properties: schemaProperties };
  }

  if (type.getNumberIndexType()) {
    return {
      type: "array",
      items: checkerTypeToOpenApiSchema(type.getNumberIndexType()!, checker, ts, stack),
    };
  }

  if (type.getStringIndexType()) {
    return {
      type: "object",
      additionalProperties: checkerTypeToOpenApiSchema(
        type.getStringIndexType()!,
        checker,
        ts,
        stack,
      ),
    };
  }

  return { type: "object" };
}

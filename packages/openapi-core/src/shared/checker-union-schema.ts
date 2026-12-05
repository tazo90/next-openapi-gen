import type { OpenAPIDefinition } from "./types.js";

export type CheckerUnionMember = {
  /** Set when the member is a string, number or boolean literal type. */
  literal?: { value: string | number | boolean } | undefined;
  convert: () => OpenAPIDefinition;
};

/**
 * Build the schema for a union the TypeScript checker resolved, shared by the classic
 * and native compiler adapters. `members` excludes `null` / `undefined` / `void`;
 * `nullable` says whether `null` was one of them.
 *
 * Literals of one primitive type merge into a single `enum` member, and `true | false`
 * (how the checker spells `boolean`) becomes `{ type: "boolean" }`. Other members go
 * into `anyOf`: a TypeScript union is not exclusive (a value may match several object
 * members structurally), so `oneOf` would reject valid values. Zod unions emit `anyOf`
 * for the same reason.
 */
export function buildCheckerUnionSchema(
  members: readonly CheckerUnionMember[],
  nullable: boolean,
): OpenAPIDefinition {
  const withNullable = (schema: OpenAPIDefinition): OpenAPIDefinition =>
    nullable ? { ...schema, nullable: true } : schema;

  if (members.length === 0) {
    return nullable ? { type: "null" } : {};
  }

  const booleanLiterals = new Set(
    members.flatMap((member) =>
      typeof member.literal?.value === "boolean" ? [member.literal.value] : [],
    ),
  );
  const collapseBoolean = booleanLiterals.has(true) && booleanLiterals.has(false);

  const schemas: OpenAPIDefinition[] = [];
  const enumByType = new Map<string, OpenAPIDefinition>();
  for (const member of members) {
    const value = member.literal?.value;
    if (value === undefined) {
      schemas.push(member.convert());
      continue;
    }

    const valueType = typeof value;
    const existing = enumByType.get(valueType);
    if (valueType === "boolean" && collapseBoolean) {
      if (!existing) {
        const booleanSchema: OpenAPIDefinition = { type: "boolean" };
        enumByType.set(valueType, booleanSchema);
        schemas.push(booleanSchema);
      }
      continue;
    }

    if (existing) {
      existing.enum!.push(value);
      continue;
    }

    const enumSchema: OpenAPIDefinition = { type: valueType, enum: [value] };
    enumByType.set(valueType, enumSchema);
    schemas.push(enumSchema);
  }

  if (schemas.length === 1) {
    return withNullable(schemas[0]!);
  }

  return withNullable({ anyOf: schemas });
}

import * as t from "@babel/types";
import { describe, expect, it } from "vitest";

import { stripTypeWrappers } from "@workspace/openapi-core/schema/zod/type-wrappers.js";
import { parseTypeScriptFile } from "@workspace/openapi-core/shared/utils.js";

function parseInitializer(source: string): t.Expression {
  const statement = parseTypeScriptFile(`const value = ${source};`).program.body[0];
  if (!t.isVariableDeclaration(statement) || !statement.declarations[0]?.init) {
    throw new Error("Expected an initializer");
  }
  return statement.declarations[0].init;
}

function print(node: t.Node): string {
  if (t.isIdentifier(node)) return node.name;
  if (t.isMemberExpression(node) && t.isIdentifier(node.property)) {
    return `${print(node.object)}.${node.property.name}`;
  }
  if (t.isCallExpression(node)) return `${print(node.callee)}()`;
  return node.type;
}

describe("stripTypeWrappers", () => {
  it("removes casts, satisfies, non-null and type assertions around an expression", () => {
    expect(print(stripTypeWrappers(parseInitializer("z.string() as unknown as Foo")))).toBe(
      "z.string()",
    );
    expect(print(stripTypeWrappers(parseInitializer("z.string() satisfies Foo")))).toBe(
      "z.string()",
    );
    expect(print(stripTypeWrappers(parseInitializer("z.string()!")))).toBe("z.string()");
    // `<Foo>expr` only parses outside JSX files, so build the assertion node directly.
    const assertion = t.tsTypeAssertion(t.tsAnyKeyword(), parseInitializer("z.string()"));
    expect(print(stripTypeWrappers(assertion))).toBe("z.string()");
  });

  it("removes wrappers from every receiver in a method chain without mutating the input", () => {
    const input = parseInitializer("((z.string() as unknown as Foo).min(1)!).nullable()");
    const stripped = stripTypeWrappers(input);
    expect(print(stripped)).toBe("z.string().min().nullable()");
    expect(stripped).not.toBe(input);
    expect(print(input)).toBe("TSNonNullExpression.nullable()");
  });

  it("returns the original node when there is nothing to strip", () => {
    const input = parseInitializer("z.string().min(1)");
    expect(stripTypeWrappers(input)).toBe(input);
  });
});

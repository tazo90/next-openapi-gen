import * as t from "@babel/types";
import { describe, expect, it } from "vitest";

import {
  applyValibotAction,
  applyValibotTransformation,
  isKnownValibotPipeItem,
  type ValibotActionContext,
} from "@workspace/openapi-core/schema/valibot/valibot-actions.js";
import type { OpenApiSchema } from "@workspace/openapi-core/shared/types.js";
import { parseTypeScriptFile } from "@workspace/openapi-core/shared/utils.js";

function call(source: string): t.CallExpression {
  const statement = parseTypeScriptFile(`(${source});`).program.body[0];
  if (
    !statement ||
    !t.isExpressionStatement(statement) ||
    !t.isCallExpression(statement.expression)
  ) {
    throw new Error(`Expected a call expression: ${source}`);
  }
  return statement.expression;
}

/** A context that evaluates plain literals and reports everything else as unresolved. */
function createContext(): ValibotActionContext & {
  unresolved: string[];
  unknown: string[];
} {
  const unresolved: string[] = [];
  const unknown: string[] = [];
  return {
    unresolved,
    unknown,
    resolveStatic: (node) => {
      if (!node) return undefined;
      if (t.isStringLiteral(node) || t.isNumericLiteral(node) || t.isBooleanLiteral(node)) {
        return node.value;
      }
      if (t.isArrayExpression(node) || t.isObjectExpression(node)) {
        // oxlint-disable-next-line typescript/no-implied-eval -- literal test fixtures only.
        return new Function(`return (${JSON.stringify(nodeToValue(node))});`)();
      }
      if (t.isIdentifier(node, { name: "Infinity" })) return Number.POSITIVE_INFINITY;
      if (t.isNewExpression(node)) return new Date(0);
      return undefined;
    },
    reportUnresolvedArgument: (name) => unresolved.push(name),
    reportUnknownAction: (name) => unknown.push(name),
  };
}

function nodeToValue(node: t.Node): unknown {
  if (t.isArrayExpression(node)) return node.elements.map((element) => nodeToValue(element!));
  if (t.isObjectExpression(node)) {
    return Object.fromEntries(
      node.properties.map((property) => {
        const objectProperty = property as t.ObjectProperty;
        const key = t.isIdentifier(objectProperty.key) ? objectProperty.key.name : "";
        return [key, nodeToValue(objectProperty.value)];
      }),
    );
  }
  if (t.isStringLiteral(node) || t.isNumericLiteral(node) || t.isBooleanLiteral(node)) {
    return node.value;
  }
  return null;
}

function apply(source: string, schema: OpenApiSchema = { type: "string" }) {
  const context = createContext();
  const name = source.slice(0, source.indexOf("("));
  const result = applyValibotAction(name, call(source), schema, context);
  return { result, context };
}

describe("applyValibotAction", () => {
  it("leaves validations OpenAPI cannot express untouched", () => {
    expect(apply("trim()").result).toEqual({ type: "string" });
    expect(apply("check(() => true)").result).toEqual({ type: "string" });
  });

  it("reports dynamic arguments instead of guessing a constraint", () => {
    const dynamicActions = [
      "startsWith(prefix)",
      "endsWith(suffix)",
      "includes(part)",
      "minLength(min)",
      "maxLength(max)",
      "length(size)",
      "minEntries(min)",
      "maxEntries(max)",
      "entries(size)",
      "minValue(min)",
      "multipleOf(step)",
      "description(text)",
      "title(text)",
      "examples(list)",
      "metadata(meta)",
      "value(item)",
      "values(list)",
      "regex(pattern)",
    ];
    for (const source of dynamicActions) {
      const { result, context } = apply(source);
      expect(result).toEqual({ type: "string" });
      expect(context.unresolved).toEqual([source.slice(0, source.indexOf("("))]);
    }
  });

  it("skips bounds that are not finite numbers without reporting them as unresolved", () => {
    const date = apply("minValue(new Date(0))", { type: "string", format: "date-time" });
    expect(date.result).toEqual({ type: "string", format: "date-time" });
    expect(date.context.unresolved).toEqual([]);

    const infinite = apply("maxValue(Infinity)", { type: "number" });
    expect(infinite.result).toEqual({ type: "number" });
  });

  it("keeps the first regex-backed pattern", () => {
    expect(apply('startsWith("a")', { type: "string", pattern: "^x" }).result).toEqual({
      type: "string",
      pattern: "^x",
    });
  });

  it("merges examples from examples() and metadata()", () => {
    expect(apply('examples(["b"])', { type: "string", examples: ["a"] }).result).toEqual({
      type: "string",
      examples: ["a", "b"],
    });
    expect(
      apply('metadata({ examples: ["b"], deprecated: true })', { type: "string", examples: ["a"] })
        .result,
    ).toEqual({ type: "string", examples: ["a", "b"], deprecated: true });
    expect(apply('metadata({ examples: ["b"] })').result).toEqual({
      type: "string",
      examples: ["b"],
    });
    expect(apply("metadata(1)").context.unresolved).toEqual(["metadata"]);
  });

  it("maps bounds, lengths and values to JSON Schema keywords", () => {
    expect(apply("maxLength(3)").result).toEqual({ type: "string", maxLength: 3 });
    expect(apply("length(2)", { type: "array" }).result).toEqual({
      type: "array",
      minItems: 2,
      maxItems: 2,
    });
    expect(apply("minEntries(1)", { type: "object" }).result).toMatchObject({ minProperties: 1 });
    expect(apply("multipleOf(2)", { type: "number" }).result).toEqual({
      type: "number",
      multipleOf: 2,
    });
    expect(apply('description("Text")').result).toEqual({ type: "string", description: "Text" });
    expect(apply('values(["a", 1, true])').result).toEqual({
      type: "string",
      enum: ["a", 1, true],
    });
  });

  it("reports names it does not know", () => {
    const { result, context } = apply("futureAction()");
    expect(result).toEqual({ type: "string" });
    expect(context.unknown).toEqual(["futureAction"]);
  });
});

describe("applyValibotTransformation", () => {
  it("describes the output of type-changing transformations and keeps annotations", () => {
    const annotated: OpenApiSchema = { type: "string", title: "Count", description: "As text" };
    expect(applyValibotTransformation("toNumber", call("toNumber()"), annotated)).toEqual({
      type: "number",
      title: "Count",
      description: "As text",
    });
    expect(applyValibotTransformation("transform", call("transform(String)"), {})).toEqual({
      type: "string",
    });
    expect(applyValibotTransformation("transform", call("transform(Boolean)"), {})).toEqual({
      type: "boolean",
    });
    expect(applyValibotTransformation("transform", call("transform(parseThing)"), {})).toEqual({});
    expect(applyValibotTransformation("findItem", call("findItem(() => true)"), {})).toEqual({});
    expect(applyValibotTransformation("rawTransform", call("rawTransform(fn)"), {})).toEqual({});
  });

  it("knows which pipe items are actions", () => {
    expect(isKnownValibotPipeItem("email")).toBe(true);
    expect(isKnownValibotPipeItem("transform")).toBe(true);
    expect(isKnownValibotPipeItem("object")).toBe(false);
  });
});

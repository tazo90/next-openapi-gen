import { describe, expect, it } from "vitest";

import { checkerTypeToOpenApiSchema } from "@workspace/openapi-core/shared/classic-typescript-schema.js";

type CheckerArgs = Parameters<typeof checkerTypeToOpenApiSchema>;

// The fakes below implement only the checker members the converter reads.
const convert = (type: unknown, checker: unknown, stack: Set<string>, ts: unknown) =>
  checkerTypeToOpenApiSchema(
    type as CheckerArgs[0],
    checker as CheckerArgs[1],
    ts as CheckerArgs[2],
    stack,
  );

const ts = {
  TypeFlags: {
    StringLike: 1,
    NumberLike: 2,
    BooleanLike: 4,
    BooleanLiteral: 8,
    TemplateLiteral: 16,
    Null: 32,
    Undefined: 64,
    Any: 128,
    Never: 256,
    Unknown: 512,
    Void: 1024,
  },
  SymbolFlags: { Optional: 1 },
};

const makeType = (overrides: Record<string, unknown> = {}) => ({
  flags: 0,
  isStringLiteral: () => false,
  isNumberLiteral: () => false,
  isUnion: () => false,
  getNumberIndexType: () => undefined,
  getStringIndexType: () => undefined,
  ...overrides,
});

const baseChecker = {
  getApparentType: (type: unknown) => type,
  getPropertiesOfType: (type: { properties?: unknown[] }) => type.properties ?? [],
  typeToString: (type: { label?: string }) => type.label ?? "Type",
  isTupleType: () => false,
  isArrayType: () => false,
  getTypeArguments: () => [],
  getTypeOfSymbolAtLocation: (symbol: { type?: unknown }) =>
    symbol.type ?? makeType({ flags: ts.TypeFlags.StringLike, label: "string" }),
};

const property = (
  name: string,
  type: unknown,
  {
    optional = false,
    text = "",
    pos = 0,
  }: { optional?: boolean; text?: string; pos?: number } = {},
) => ({
  getName: () => name,
  flags: optional ? ts.SymbolFlags.Optional : 0,
  type,
  valueDeclaration: { pos, getSourceFile: () => ({ text }) },
});

describe("classic TypeScript checker schema mapping", () => {
  it("covers the checker schema mapping branches", () => {
    const declaration = { pos: 0, getSourceFile: () => ({ text: "" }) };
    const checker = {
      getApparentType: (type: unknown) => type,
      getPropertiesOfType: () => [],
      typeToString: (type: { label?: string }) => type.label ?? "Type",
      isTupleType: () => false,
      isArrayType: () => false,
      getTypeArguments: () => [],
      getTypeOfSymbolAtLocation: (_symbol: unknown, _decl: unknown) =>
        makeType({ flags: ts.TypeFlags.StringLike, label: "string" }),
    };

    expect(
      convert(
        makeType({ flags: ts.TypeFlags.StringLike, isStringLiteral: () => true, value: "x" }),
        checker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "string", enum: ["x"] });
    expect(
      convert(
        makeType({ flags: ts.TypeFlags.NumberLike, isNumberLiteral: () => true, value: 3 }),
        checker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "number", enum: [3] });
    expect(
      convert(
        makeType({ flags: ts.TypeFlags.BooleanLiteral, label: "true" }),
        checker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "boolean", enum: [true] });
    expect(
      convert(makeType({ flags: ts.TypeFlags.TemplateLiteral }), checker, new Set(), ts),
    ).toEqual({ type: "string" });
    expect(convert(makeType({ flags: ts.TypeFlags.Null }), checker, new Set(), ts)).toEqual({
      type: "null",
    });
    expect(
      convert(
        makeType({
          getSymbol: () => ({ name: "Date" }),
          label: "Date",
        }),
        checker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "string", format: "date-time" });
    const apparent = makeType({
      label: "Apparent",
      getPropertiesOfType: undefined,
    });
    const apparentChecker = {
      ...checker,
      getApparentType: () => apparent,
      getPropertiesOfType: (type: { label?: string }) =>
        type.label === "Apparent"
          ? [{ name: "id", flags: 0, valueDeclaration: declaration, getName: () => "id" }]
          : [],
    };
    expect(convert(makeType({ label: "ClassLike" }), apparentChecker, new Set(), ts)).toMatchObject(
      { type: "object" },
    );

    const stringMember = makeType({
      flags: ts.TypeFlags.StringLike,
      isStringLiteral: () => true,
      value: "a",
    });
    const nullMember = makeType({ flags: ts.TypeFlags.Null });
    expect(
      convert(
        makeType({
          isUnion: () => true,
          types: [stringMember, nullMember],
        }),
        checker,
        new Set(),
        ts,
      ),
    ).toMatchObject({ type: "string", enum: ["a"], nullable: true });

    const numberMember = makeType({ flags: ts.TypeFlags.NumberLike, label: "number" });
    expect(
      convert(
        makeType({
          isUnion: () => true,
          types: [numberMember, nullMember],
        }),
        checker,
        new Set(),
        ts,
      ),
    ).toMatchObject({ type: "number", nullable: true });

    expect(
      convert(
        makeType({
          isUnion: () => true,
          types: [stringMember, numberMember],
        }),
        checker,
        new Set(),
        ts,
      ),
    ).toMatchObject({ anyOf: expect.any(Array) });

    const tupleChecker = {
      ...checker,
      isTupleType: () => true,
      getTypeArguments: () => [makeType({ flags: ts.TypeFlags.StringLike, label: "string" })],
    };
    expect(convert(makeType({ label: "tuple" }), tupleChecker, new Set(), ts)).toMatchObject({
      type: "array",
      items: false,
      minItems: 1,
    });

    const arrayChecker = {
      ...checker,
      isArrayType: () => true,
      getTypeArguments: () => [makeType({ flags: ts.TypeFlags.NumberLike, label: "number" })],
    };
    expect(convert(makeType({ label: "array" }), arrayChecker, new Set(), ts)).toEqual({
      type: "array",
      items: { type: "number" },
    });

    const propertyChecker = {
      ...checker,
      getPropertiesOfType: () => [
        {
          getName: () => "id",
          flags: 0,
          valueDeclaration: declaration,
          declarations: [declaration],
        },
        {
          getName: () => "skip",
          flags: 0,
          declarations: [],
        },
        {
          getName: () => "name",
          flags: ts.SymbolFlags.Optional,
          valueDeclaration: declaration,
        },
      ],
    };
    expect(convert(makeType({ label: "User" }), propertyChecker, new Set(), ts)).toMatchObject({
      type: "object",
      properties: { id: { type: "string" }, name: { type: "string" } },
      required: ["id"],
    });

    const indexType = makeType({
      label: "indexed",
      getNumberIndexType: () => makeType({ flags: ts.TypeFlags.StringLike, label: "string" }),
    });
    expect(convert(indexType, checker, new Set(), ts)).toEqual({
      type: "array",
      items: { type: "string" },
    });
    const stringIndex = makeType({
      label: "record",
      getStringIndexType: () => makeType({ flags: ts.TypeFlags.NumberLike, label: "number" }),
    });
    expect(convert(stringIndex, checker, new Set(), ts)).toEqual({
      type: "object",
      additionalProperties: { type: "number" },
    });

    const seen = new Set(["User"]);
    expect(convert(makeType({ label: "User" }), checker, seen, ts)).toEqual({ type: "object" });

    expect(
      convert(
        makeType({ flags: ts.TypeFlags.BooleanLike, label: "boolean" }),
        checker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "boolean" });
    expect(
      convert(
        makeType({ flags: ts.TypeFlags.BooleanLiteral, label: "false" }),
        checker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "boolean", enum: [false] });
    expect(
      convert(
        makeType({ flags: ts.TypeFlags.StringLike, label: "string" }),
        checker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "string" });
    expect(
      convert(
        makeType({ flags: ts.TypeFlags.NumberLike, label: "number" }),
        checker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "number" });
    expect(
      convert(
        makeType({ flags: ts.TypeFlags.Undefined, label: "undefined" }),
        checker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "object" });
    expect(
      convert(makeType({ flags: ts.TypeFlags.Any, label: "any" }), checker, new Set(), ts),
    ).toEqual({ type: "object" });
    expect(
      convert(makeType({ flags: ts.TypeFlags.Never, label: "never" }), checker, new Set(), ts),
    ).toEqual({ type: "object" });
    expect(
      convert(makeType({ flags: ts.TypeFlags.Unknown, label: "unknown" }), checker, new Set(), ts),
    ).toEqual({ type: "object" });
    expect(
      convert(makeType({ flags: ts.TypeFlags.Void, label: "void" }), checker, new Set(), ts),
    ).toEqual({ type: "object" });

    const trueMember = makeType({ flags: ts.TypeFlags.BooleanLiteral, label: "true" });
    const falseMember = makeType({ flags: ts.TypeFlags.BooleanLiteral, label: "false" });
    expect(
      convert(
        makeType({
          isUnion: () => true,
          types: [trueMember, falseMember],
        }),
        checker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "boolean" });

    const firstNumber = makeType({
      flags: ts.TypeFlags.NumberLike,
      isNumberLiteral: () => true,
      value: 1,
    });
    const secondNumber = makeType({
      flags: ts.TypeFlags.NumberLike,
      isNumberLiteral: () => true,
      value: 2,
    });
    expect(
      convert(
        makeType({
          isUnion: () => true,
          types: [firstNumber, secondNumber],
        }),
        checker,
        new Set(),
        ts,
      ),
    ).toMatchObject({ type: "number", enum: [1, 2] });

    const emptyArrayChecker = {
      ...checker,
      isArrayType: () => true,
      getTypeArguments: () => [],
    };
    expect(convert(makeType({ label: "emptyArray" }), emptyArrayChecker, new Set(), ts)).toEqual({
      type: "array",
      items: { type: "object" },
    });

    const optionalOnlyChecker = {
      ...checker,
      getPropertiesOfType: () => [
        {
          getName: () => "nick",
          flags: ts.SymbolFlags.Optional,
          valueDeclaration: declaration,
        },
      ],
    };
    expect(
      convert(makeType({ label: "OptionalUser" }), optionalOnlyChecker, new Set(), ts),
    ).toEqual({
      type: "object",
      properties: { nick: { type: "string" } },
    });
  });

  it("drops undefined and void from unions instead of emitting an object branch", () => {
    const numberType = makeType({ flags: ts.TypeFlags.NumberLike, label: "number" });
    const undefinedType = makeType({ flags: ts.TypeFlags.Undefined, label: "undefined" });
    const voidType = makeType({ flags: ts.TypeFlags.Void, label: "void" });
    const nullType = makeType({ flags: ts.TypeFlags.Null, label: "null" });
    const stringType = makeType({ flags: ts.TypeFlags.StringLike, label: "string" });

    expect(
      convert(
        makeType({ isUnion: () => true, types: [undefinedType, numberType] }),
        baseChecker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "number" });
    expect(
      convert(
        makeType({ isUnion: () => true, types: [stringType, nullType, undefinedType, voidType] }),
        baseChecker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "string", nullable: true });
    expect(
      convert(
        makeType({ isUnion: () => true, types: [undefinedType] }),
        baseChecker,
        new Set(),
        ts,
      ),
    ).toEqual({});
    expect(
      convert(
        makeType({ isUnion: () => true, types: [nullType, undefinedType] }),
        baseChecker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "null" });
  });

  it("collapses true | false into boolean and groups literals of one type", () => {
    const trueType = makeType({ flags: ts.TypeFlags.BooleanLiteral, label: "true" });
    const falseType = makeType({ flags: ts.TypeFlags.BooleanLiteral, label: "false" });
    const undefinedType = makeType({ flags: ts.TypeFlags.Undefined, label: "undefined" });
    const literal = (value: string) =>
      makeType({ flags: ts.TypeFlags.StringLike, isStringLiteral: () => true, value });

    expect(
      convert(
        makeType({ isUnion: () => true, types: [undefinedType, falseType, trueType] }),
        baseChecker,
        new Set(),
        ts,
      ),
    ).toEqual({ type: "boolean" });
    expect(
      convert(
        makeType({
          isUnion: () => true,
          types: [literal("a"), falseType, literal("b"), trueType],
        }),
        baseChecker,
        new Set(),
        ts,
      ),
    ).toEqual({ anyOf: [{ type: "string", enum: ["a", "b"] }, { type: "boolean" }] });
  });

  it("expands a type used by two sibling properties both times", () => {
    const address = makeType({
      label: "Address",
      properties: [property("street", makeType({ flags: ts.TypeFlags.StringLike }))],
    });
    const order = makeType({
      label: "Order",
      properties: [property("billing", address), property("shipping", address)],
    });

    const schema = convert(order, baseChecker, new Set(), ts);
    const addressSchema = {
      type: "object",
      properties: { street: { type: "string" } },
      required: ["street"],
    };
    expect(schema.properties).toEqual({ billing: addressSchema, shipping: addressSchema });
  });

  it("still stops at a type that contains itself", () => {
    const node: Record<string, unknown> = makeType({ label: "Node" });
    node.properties = [property("next", node, { optional: true })];

    expect(convert(node, baseChecker, new Set(), ts)).toEqual({
      type: "object",
      properties: { next: { type: "object" } },
    });
  });

  it("reads property descriptions and tags from the JSDoc above the declaration", () => {
    const text = `type A = {
  // not this one
  /** Billing address
   * @format uri
   * @example "https://x.test"
   */
  billing: string;
  /* plain block comment */
  plain: string;
};`;
    const stringType = makeType({ flags: ts.TypeFlags.StringLike, label: "string" });
    const schema = convert(
      makeType({
        label: "A",
        properties: [
          property("billing", stringType, { text, pos: text.indexOf("{") + 1 }),
          property("plain", stringType, { text, pos: text.indexOf(";") + 1 }),
        ],
      }),
      baseChecker,
      new Set(),
      ts,
    );

    expect(schema.properties).toEqual({
      billing: {
        type: "string",
        description: "Billing address",
        format: "uri",
        example: "https://x.test",
      },
      plain: { type: "string" },
    });
  });
});

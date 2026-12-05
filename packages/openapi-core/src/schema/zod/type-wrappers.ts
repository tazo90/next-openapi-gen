import * as t from "@babel/types";

type TypeWrapper =
  | t.TSAsExpression
  | t.TSSatisfiesExpression
  | t.TSNonNullExpression
  | t.TSTypeAssertion
  | t.TSInstantiationExpression
  | t.ParenthesizedExpression;

function isTypeWrapper(node: t.Node): node is TypeWrapper {
  return (
    t.isTSAsExpression(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isTSNonNullExpression(node) ||
    t.isTSTypeAssertion(node) ||
    t.isTSInstantiationExpression(node) ||
    t.isParenthesizedExpression(node)
  );
}

/**
 * Remove compile-time-only wrappers from a Zod expression and from every receiver in its
 * method chain, so `(z.string() as unknown as z.ZodType<T>).nullable()` converts like
 * `z.string().nullable()`. Call arguments are left alone; they are unwrapped when converted.
 * Nodes are cloned only where a wrapper is removed.
 */
export function stripTypeWrappers<T extends t.Node>(node: T): T | t.Expression {
  let current: t.Node = node;
  while (isTypeWrapper(current)) {
    current = current.expression;
  }

  if (
    t.isCallExpression(current) &&
    t.isMemberExpression(current.callee) &&
    !t.isPrivateName(current.callee.property)
  ) {
    const receiver = current.callee.object;
    const strippedReceiver = stripTypeWrappers(receiver);
    if (strippedReceiver !== receiver) {
      return {
        ...current,
        callee: { ...current.callee, object: strippedReceiver },
      };
    }
  }

  return current as T | t.Expression;
}

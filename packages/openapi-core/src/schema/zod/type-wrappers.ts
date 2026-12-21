import * as t from "@babel/types";

type TypeWrapper =
  | t.TSAsExpression
  | t.TSSatisfiesExpression
  | t.TSNonNullExpression
  | t.TSTypeAssertion
  | t.TSInstantiationExpression
  | t.ParenthesizedExpression;

function isTypeWrapper(node: t.Node): node is TypeWrapper {
  const { type } = node;
  return (
    type === "TSAsExpression" ||
    type === "TSSatisfiesExpression" ||
    type === "TSNonNullExpression" ||
    type === "TSTypeAssertion" ||
    type === "TSInstantiationExpression" ||
    type === "ParenthesizedExpression"
  );
}

/** Whether the node or any receiver in its method chain is wrapped. */
function hasTypeWrapper(node: t.Node): boolean {
  let current = node;
  while (!isTypeWrapper(current)) {
    if (current.type !== "CallExpression" || current.callee.type !== "MemberExpression") {
      return false;
    }
    current = current.callee.object;
  }
  return true;
}

/**
 * Remove compile-time-only wrappers from a Zod expression and from every receiver in its
 * method chain, so `(z.string() as unknown as z.ZodType<T>).nullable()` converts like
 * `z.string().nullable()`. Call arguments are left alone; they are unwrapped when converted.
 * Nodes are cloned only where a wrapper is removed.
 */
export function stripTypeWrappers<T extends t.Node>(node: T): T | t.Expression {
  // Runs for every converted node, and almost none are wrapped.
  if (!hasTypeWrapper(node)) {
    return node;
  }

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

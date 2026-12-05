import * as t from "@babel/types";

export const VALIBOT_MODULE = "valibot";

/** How a file binds the `valibot` module. */
export type ValibotImports = {
  /** Namespace bindings: `import * as v from "valibot"`. */
  namespaces: Set<string>;
  /** Named bindings, local name -> Valibot export: `import { object as obj } from "valibot"`. */
  named: Map<string, string>;
};

export function collectValibotImports(ast: t.File): ValibotImports {
  const imports: ValibotImports = { namespaces: new Set(), named: new Map() };

  for (const statement of ast.program.body) {
    if (!t.isImportDeclaration(statement) || statement.source.value !== VALIBOT_MODULE) {
      continue;
    }

    for (const specifier of statement.specifiers) {
      if (t.isImportNamespaceSpecifier(specifier) || t.isImportDefaultSpecifier(specifier)) {
        imports.namespaces.add(specifier.local.name);
        continue;
      }

      const imported = t.isIdentifier(specifier.imported)
        ? specifier.imported.name
        : specifier.imported.value;
      imports.named.set(specifier.local.name, imported);
    }
  }

  return imports;
}

export function hasValibotImports(imports: ValibotImports): boolean {
  return imports.namespaces.size > 0 || imports.named.size > 0;
}

/**
 * Normalizes a Valibot export name: `objectAsync` -> `object`, `enum_` -> `enum`.
 * Async variants convert exactly like their sync counterparts.
 */
export function normalizeValibotName(name: string): string {
  const withoutUnderscore = name.endsWith("_") ? name.slice(0, -1) : name;
  return withoutUnderscore.length > "Async".length && withoutUnderscore.endsWith("Async")
    ? withoutUnderscore.slice(0, -"Async".length)
    : withoutUnderscore;
}

/**
 * The Valibot function a call invokes (`v.object(...)` or `object(...)` -> `"object"`),
 * or `null` when the callee is not bound to the `valibot` module.
 */
export function getValibotCallName(node: t.CallExpression, imports: ValibotImports): string | null {
  const callee = node.callee;

  if (
    t.isMemberExpression(callee) &&
    !callee.computed &&
    t.isIdentifier(callee.object) &&
    imports.namespaces.has(callee.object.name) &&
    t.isIdentifier(callee.property)
  ) {
    return normalizeValibotName(callee.property.name);
  }

  if (t.isIdentifier(callee)) {
    const imported = imports.named.get(callee.name);
    return imported ? normalizeValibotName(imported) : null;
  }

  return null;
}

/**
 * The schema a Valibot type helper infers from: `v.InferOutput<typeof UserSchema>` -> `"UserSchema"`.
 */
export function getValibotInferredSchemaName(
  node: t.TSType,
  imports: ValibotImports,
): string | null {
  if (!t.isTSTypeReference(node) || !node.typeParameters?.params.length) {
    return null;
  }

  let helperName: string | null = null;
  if (
    t.isTSQualifiedName(node.typeName) &&
    t.isIdentifier(node.typeName.left) &&
    imports.namespaces.has(node.typeName.left.name)
  ) {
    helperName = node.typeName.right.name;
  } else if (t.isIdentifier(node.typeName)) {
    helperName = imports.named.get(node.typeName.name) ?? null;
  }

  if (!helperName || !VALIBOT_INFER_HELPERS.has(helperName)) {
    return null;
  }

  const firstTypeArgument = node.typeParameters.params[0];
  return t.isTSTypeQuery(firstTypeArgument) && t.isIdentifier(firstTypeArgument.exprName)
    ? firstTypeArgument.exprName.name
    : null;
}

const VALIBOT_INFER_HELPERS: ReadonlySet<string> = new Set([
  "InferOutput",
  "InferInput",
  "Output",
  "Input",
]);

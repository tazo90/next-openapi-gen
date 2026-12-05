import type { NodePath } from "@babel/traverse";
import * as t from "@babel/types";

import { extractJSDocComments } from "../../shared/jsdoc.js";
import type { DataTypes, Diagnostic } from "../../shared/types.js";

/**
 * Why a route export could not be followed to a handler body:
 * - `re-export`: `export { GET } from "./handlers"`
 * - `imported`: `import { h } from "./x"; export { h as GET }`
 * - `destructured`: `export const { GET, POST } = handler()`
 * - `unknown-binding`: the exported name has no local declaration
 */
export type UnresolvedRouteExportReason =
  | "re-export"
  | "imported"
  | "destructured"
  | "unknown-binding";

export type RouteExportBinding = {
  /** Name the module exports, for example `GET`. */
  exportName: string;
  /** The handler declaration to analyze, or `null` when its body cannot be followed. */
  handlerNode: t.Node | null;
  /** JSDoc from the export statement, falling back to the local declaration. */
  dataTypes: DataTypes;
  unresolvedReason?: UnresolvedRouteExportReason | undefined;
  /** Module specifier for re-exports and imported bindings. */
  source?: string | undefined;
};

/**
 * Collect every name an `export` statement exports, with the handler node behind it when
 * it can be followed. Covers `export function GET`, `export const GET = ...`,
 * `export { h as GET }`, `export { GET } from "./x"` and `export const { GET } = obj`.
 */
export function collectRouteExportBindings(
  path: NodePath<t.ExportNamedDeclaration>,
  filePath: string,
  isRouteExport: (exportName: string) => boolean,
): RouteExportBinding[] {
  const { declaration, specifiers, source } = path.node;
  const bindings: RouteExportBinding[] = [];
  let statementDataTypes: DataTypes | undefined;
  const getStatementDataTypes = (): DataTypes =>
    (statementDataTypes ??= extractJSDocComments(path, filePath));

  if (t.isFunctionDeclaration(declaration) && declaration.id) {
    if (isRouteExport(declaration.id.name)) {
      bindings.push({
        exportName: declaration.id.name,
        handlerNode: declaration,
        dataTypes: getStatementDataTypes(),
      });
    }
    return bindings;
  }

  if (t.isVariableDeclaration(declaration)) {
    for (const declarator of declaration.declarations) {
      if (t.isIdentifier(declarator.id)) {
        if (isRouteExport(declarator.id.name)) {
          bindings.push({
            exportName: declarator.id.name,
            handlerNode: declarator,
            dataTypes: getStatementDataTypes(),
          });
        }
        continue;
      }

      for (const name of getPatternBindingNames(declarator.id)) {
        if (isRouteExport(name)) {
          bindings.push({
            exportName: name,
            handlerNode: null,
            dataTypes: getStatementDataTypes(),
            unresolvedReason: "destructured",
          });
        }
      }
    }
    return bindings;
  }

  for (const specifier of specifiers) {
    if (!t.isExportSpecifier(specifier)) {
      continue;
    }

    const exportName = getModuleExportName(specifier.exported);
    if (!isRouteExport(exportName)) {
      continue;
    }

    if (source) {
      bindings.push({
        exportName,
        handlerNode: null,
        dataTypes: getStatementDataTypes(),
        unresolvedReason: "re-export",
        source: source.value,
      });
      continue;
    }

    bindings.push(
      resolveLocalSpecifier(
        path,
        specifier.local.name,
        exportName,
        getStatementDataTypes,
        filePath,
      ),
    );
  }

  return bindings;
}

/**
 * Cheap text check for any export form `collectRouteExportBindings` understands.
 */
export function hasRouteExport(content: string, exportNames: readonly string[]): boolean {
  const names = exportNames.join("|");
  return (
    new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let|var)\\s+(?:${names})\\b`).test(
      content,
    ) ||
    new RegExp(`export\\s+(?:const|let|var)\\s*[{[][^=]*\\b(?:${names})\\b[^=]*[}\\]]\\s*=`).test(
      content,
    ) ||
    new RegExp(`export\\s*(?:type\\s*)?{[^}]*\\b(?:${names})\\b[^}]*}`).test(content)
  );
}

/**
 * Diagnostic for a route export whose handler body could not be analyzed. Skipped when
 * JSDoc already documents the response, since there is nothing left to infer.
 */
export function getUnresolvedRouteExportDiagnostic(binding: RouteExportBinding): Diagnostic | null {
  if (!binding.unresolvedReason || hasDocumentedResponse(binding.dataTypes)) {
    return null;
  }

  const detail =
    binding.unresolvedReason === "re-export"
      ? `is re-exported from "${binding.source}"`
      : binding.unresolvedReason === "imported"
        ? `is imported from "${binding.source}"`
        : binding.unresolvedReason === "destructured"
          ? "is destructured from an object"
          : "has no local declaration";

  return {
    code: "route-handler-unresolved",
    severity: "warning",
    message: `Route export ${binding.exportName} ${detail}, so its handler body was not analyzed. Only its JSDoc tags document this operation.`,
    metadata: {
      exportName: binding.exportName,
      reason: binding.unresolvedReason,
      ...(binding.source ? { source: binding.source } : {}),
      suggestedFix:
        "Add @response (and @body, @params or @pathParams where relevant) JSDoc tags above the export.",
    },
  };
}

function hasDocumentedResponse(dataTypes: DataTypes): boolean {
  return Boolean(
    dataTypes.responseType ||
    dataTypes.responseItemType ||
    dataTypes.successCode === "204" ||
    dataTypes.responseSet,
  );
}

function resolveLocalSpecifier(
  path: NodePath<t.ExportNamedDeclaration>,
  localName: string,
  exportName: string,
  getStatementDataTypes: () => DataTypes,
  filePath: string,
): RouteExportBinding {
  const binding = path.scope.getBinding(localName);
  const bindingPath = binding?.path;

  if (bindingPath?.isFunctionDeclaration()) {
    return {
      exportName,
      handlerNode: bindingPath.node,
      dataTypes: withFallbackJSDoc(path, getStatementDataTypes(), bindingPath, filePath),
    };
  }

  if (bindingPath?.isVariableDeclarator()) {
    const declarationPath = bindingPath.parentPath;
    if (t.isIdentifier(bindingPath.node.id)) {
      return {
        exportName,
        handlerNode: bindingPath.node,
        dataTypes: withFallbackJSDoc(path, getStatementDataTypes(), declarationPath, filePath),
      };
    }

    return {
      exportName,
      handlerNode: null,
      dataTypes: withFallbackJSDoc(path, getStatementDataTypes(), declarationPath, filePath),
      unresolvedReason: "destructured",
    };
  }

  if (
    bindingPath &&
    (bindingPath.isImportSpecifier() ||
      bindingPath.isImportDefaultSpecifier() ||
      bindingPath.isImportNamespaceSpecifier()) &&
    t.isImportDeclaration(bindingPath.parent)
  ) {
    return {
      exportName,
      handlerNode: null,
      dataTypes: getStatementDataTypes(),
      unresolvedReason: "imported",
      source: bindingPath.parent.source.value,
    };
  }

  return {
    exportName,
    handlerNode: null,
    dataTypes: getStatementDataTypes(),
    unresolvedReason: "unknown-binding",
  };
}

function withFallbackJSDoc(
  exportPath: NodePath<t.ExportNamedDeclaration>,
  statementDataTypes: DataTypes,
  declarationPath: NodePath | null,
  filePath: string,
): DataTypes {
  if (exportPath.node.leadingComments?.length || !declarationPath) {
    return statementDataTypes;
  }

  // For `const h = ...`, comments sit on the VariableDeclaration statement.
  return extractJSDocComments(declarationPath, filePath);
}

function getModuleExportName(node: t.Identifier | t.StringLiteral): string {
  return t.isIdentifier(node) ? node.name : node.value;
}

function getPatternBindingNames(node: t.LVal | t.VoidPattern): string[] {
  if (t.isIdentifier(node)) {
    return [node.name];
  }

  if (t.isAssignmentPattern(node)) {
    return getPatternBindingNames(node.left);
  }

  if (t.isRestElement(node)) {
    return getPatternBindingNames(node.argument);
  }

  if (t.isObjectPattern(node)) {
    return node.properties.flatMap((property) =>
      t.isObjectProperty(property)
        ? getPatternBindingNames(property.value as t.LVal)
        : getPatternBindingNames(property),
    );
  }

  if (t.isArrayPattern(node)) {
    return node.elements.flatMap((element) => (element ? getPatternBindingNames(element) : []));
  }

  return [];
}

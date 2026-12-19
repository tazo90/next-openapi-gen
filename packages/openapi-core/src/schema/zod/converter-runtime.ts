import path from "path";

import * as t from "@babel/types";

import { logger } from "../../shared/logger.js";
import { parseTypeScriptFile } from "../../shared/parse-typescript.js";
import type { OpenApiSchema } from "../../shared/types.js";
import { collectImportMetadata } from "./prescan.js";

type ZodConverterFileAccess = Pick<typeof import("fs"), "existsSync" | "readFileSync">;

export function parseFileWithCache(
  filePath: string,
  fileAccess: ZodConverterFileAccess,
  fileASTCache: Map<string, t.File>,
  fileImportsCache: Map<string, Record<string, string>>,
  drizzleZodImports: Set<string>,
): t.File | null {
  if (fileASTCache.has(filePath)) {
    return fileASTCache.get(filePath)!;
  }

  try {
    const content = fileAccess.readFileSync(filePath, "utf-8");
    const ast = parseTypeScriptFile(content);
    fileASTCache.set(filePath, ast);

    if (!fileImportsCache.has(filePath)) {
      const { importedModules, drizzleZodImports: importNames } = collectImportMetadata(ast);
      importNames.forEach((importName) => {
        drizzleZodImports.add(importName);
      });
      fileImportsCache.set(filePath, importedModules);
    }

    return ast;
  } catch (error) {
    logger.error(`[Factory] Error parsing file '${filePath}': ${error}`);
    return null;
  }
}

export function resolveImportPath(
  currentFilePath: string,
  importSource: string,
  fileAccess: Pick<typeof import("fs"), "existsSync">,
): string | null {
  if (importSource.startsWith(".")) {
    // Use posix path operations for virtual/POSIX-style absolute paths (e.g. /virtual/...)
    const pathOps = currentFilePath.startsWith("/") ? path.posix : path;
    const currentDir = pathOps.dirname(currentFilePath);
    const resolvedPath = pathOps.resolve(currentDir, importSource);
    const extensions = [".ts", ".tsx", ".js", ".jsx"];
    const hasSourceExtension = extensions.some((extension) => resolvedPath.endsWith(extension));

    if (hasSourceExtension && fileAccess.existsSync(resolvedPath)) {
      return resolvedPath;
    }

    if (!hasSourceExtension) {
      for (const ext of extensions) {
        const withExt = resolvedPath + ext;
        if (fileAccess.existsSync(withExt)) {
          return withExt;
        }
      }

      for (const ext of extensions) {
        const indexPath = pathOps.join(resolvedPath, `index${ext}`);
        if (fileAccess.existsSync(indexPath)) {
          return indexPath;
        }
      }
    }
  }

  return null;
}

export function extractReturnNode(functionNode: t.Node): t.Node | null {
  if (t.isArrowFunctionExpression(functionNode) && !t.isBlockStatement(functionNode.body)) {
    return functionNode.body;
  }

  const body =
    t.isFunctionDeclaration(functionNode) ||
    t.isArrowFunctionExpression(functionNode) ||
    t.isFunctionExpression(functionNode)
      ? functionNode.body
      : null;

  if (!body || !t.isBlockStatement(body)) {
    return null;
  }

  const findReturn = (statements: t.Statement[]): t.Node | null => {
    for (const stmt of statements) {
      if (t.isReturnStatement(stmt) && stmt.argument) {
        return stmt.argument;
      }

      if (t.isIfStatement(stmt)) {
        if (t.isBlockStatement(stmt.consequent)) {
          const found = findReturn(stmt.consequent.body);
          if (found) {
            return found;
          }
        } else if (t.isReturnStatement(stmt.consequent) && stmt.consequent.argument) {
          return stmt.consequent.argument;
        }

        if (stmt.alternate) {
          if (t.isBlockStatement(stmt.alternate)) {
            const found = findReturn(stmt.alternate.body);
            if (found) {
              return found;
            }
          } else if (t.isReturnStatement(stmt.alternate) && stmt.alternate.argument) {
            return stmt.alternate.argument;
          }
        }
      }
    }

    return null;
  };

  return findReturn(body.body);
}

export function substituteParameters(node: t.Node, paramMap: Map<string, t.Node>): t.Node {
  const cloned = t.cloneNode(node, true, false);

  const substitute = (currentNode: t.Node): t.Node => {
    if (t.isIdentifier(currentNode)) {
      if (paramMap.has(currentNode.name)) {
        return t.cloneNode(paramMap.get(currentNode.name)!, true, false);
      }
      return currentNode;
    }

    if (t.isCallExpression(currentNode)) {
      return t.callExpression(
        substitute(currentNode.callee) as t.Expression,
        currentNode.arguments.map((arg) => {
          if (t.isSpreadElement(arg)) {
            return t.spreadElement(substitute(arg.argument) as t.Expression);
          }
          return substitute(arg) as t.Expression;
        }),
      );
    }

    if (t.isMemberExpression(currentNode)) {
      return t.memberExpression(
        substitute(currentNode.object) as t.Expression,
        currentNode.computed
          ? (substitute(currentNode.property) as t.Expression)
          : currentNode.property,
        currentNode.computed,
      );
    }

    if (t.isObjectExpression(currentNode)) {
      return t.objectExpression(
        currentNode.properties.map((prop) => {
          if (t.isObjectProperty(prop)) {
            return t.objectProperty(
              prop.computed ? (substitute(prop.key) as t.Expression) : prop.key,
              substitute(prop.value) as t.Expression,
              prop.computed,
              prop.shorthand,
            );
          }
          if (t.isSpreadElement(prop)) {
            return t.spreadElement(substitute(prop.argument) as t.Expression);
          }
          return prop;
        }),
      );
    }

    if (t.isArrayExpression(currentNode)) {
      return t.arrayExpression(
        currentNode.elements.map((element) => {
          if (!element) {
            return null;
          }
          if (t.isSpreadElement(element)) {
            return t.spreadElement(substitute(element.argument) as t.Expression);
          }
          return substitute(element) as t.Expression;
        }),
      );
    }

    // A callback such as `z.lazy(() => schema)` uses the factory's parameters too,
    // unless its own parameters shadow them.
    if (t.isArrowFunctionExpression(currentNode) && !t.isBlockStatement(currentNode.body)) {
      const shadowed = currentNode.params.flatMap((param) =>
        t.isIdentifier(param) && paramMap.has(param.name) ? [param.name] : [],
      );
      const body =
        shadowed.length > 0
          ? substituteParameters(
              currentNode.body,
              new Map([...paramMap].filter(([name]) => !shadowed.includes(name))),
            )
          : substitute(currentNode.body);
      return t.arrowFunctionExpression(currentNode.params, body as t.Expression, currentNode.async);
    }

    if (
      t.isTSAsExpression(currentNode) ||
      t.isTSSatisfiesExpression(currentNode) ||
      t.isTSNonNullExpression(currentNode)
    ) {
      currentNode.expression = substitute(currentNode.expression) as t.Expression;
      return currentNode;
    }

    return currentNode;
  };

  return substitute(cloned);
}

/**
 * Adds the `const` declarations in a factory's body to the substitution map, in order,
 * so a returned schema built from a local such as `const leaf = z.object({ field })`
 * uses the call site's arguments instead of looking the local up by name. A local
 * function is left out, since it is a helper rather than a schema.
 */
function addLocalConstBindings(factoryNode: t.Node, paramMap: Map<string, t.Node>): void {
  const body =
    t.isFunctionDeclaration(factoryNode) ||
    t.isArrowFunctionExpression(factoryNode) ||
    t.isFunctionExpression(factoryNode)
      ? factoryNode.body
      : null;

  if (!body || !t.isBlockStatement(body)) {
    return;
  }

  for (const statement of body.body) {
    if (!t.isVariableDeclaration(statement) || statement.kind !== "const") {
      continue;
    }

    for (const declarator of statement.declarations) {
      if (
        !t.isIdentifier(declarator.id) ||
        !declarator.init ||
        t.isArrowFunctionExpression(declarator.init) ||
        t.isFunctionExpression(declarator.init)
      ) {
        continue;
      }

      // The map does not hold the local yet, so a reference to itself, for example
      // inside `z.lazy`, stays an identifier and resolves like any other name.
      paramMap.set(declarator.id.name, substituteParameters(declarator.init, paramMap));
      logger.debug(`[Factory] Mapped local constant '${declarator.id.name}'`);
    }
  }
}

export function expandFactoryCall(
  factoryNode: t.Node,
  callNode: t.CallExpression,
  processZodNode: (node: t.Node) => OpenApiSchema,
): OpenApiSchema | null {
  if (
    !t.isFunctionDeclaration(factoryNode) &&
    !t.isArrowFunctionExpression(factoryNode) &&
    !t.isFunctionExpression(factoryNode)
  ) {
    return null;
  }

  logger.debug(`[Factory] Expanding factory call with ${callNode.arguments.length} arguments`);

  const paramMap = new Map<string, t.Node>();
  const params = factoryNode.params;

  for (let i = 0; i < params.length && i < callNode.arguments.length; i++) {
    const param = params[i];
    const arg = callNode.arguments[i];

    if (t.isIdentifier(param) && arg) {
      paramMap.set(param.name, arg);
      logger.debug(`[Factory] Mapped parameter '${param.name}' to argument`);
    } else if (t.isObjectPattern(param) && t.isObjectExpression(arg)) {
      for (const property of param.properties) {
        if (!t.isObjectProperty(property) || !t.isIdentifier(property.value)) {
          continue;
        }

        const keyName = getObjectKeyName(property.key);
        if (!keyName) {
          continue;
        }

        const matchingArgProperty = arg.properties.find(
          (argProperty): argProperty is t.ObjectProperty =>
            t.isObjectProperty(argProperty) && getObjectKeyName(argProperty.key) === keyName,
        );
        if (matchingArgProperty) {
          paramMap.set(property.value.name, matchingArgProperty.value);
          logger.debug(`[Factory] Mapped destructured parameter '${property.value.name}'`);
        }
      }
    }
  }

  addLocalConstBindings(factoryNode, paramMap);

  const returnNode = extractReturnNode(factoryNode);
  if (!returnNode) {
    logger.debug("[Factory] No return statement found in factory");
    return null;
  }

  logger.debug(`[Factory] Return node type: ${returnNode.type}`);

  const substitutedNode = substituteParameters(returnNode, paramMap);
  logger.debug(`[Factory] Substituted node type: ${substitutedNode.type}`);

  const result = processZodNode(substitutedNode);
  if (result) {
    logger.debug(
      `[Factory] Successfully processed substituted node, result has ${Object.keys(result).length} keys`,
    );
  } else {
    logger.debug("[Factory] Failed to process substituted node");
  }

  return result;
}

function getObjectKeyName(key: t.Node): string | null {
  if (t.isIdentifier(key)) {
    return key.name;
  }

  if (t.isStringLiteral(key)) {
    return key.value;
  }

  return null;
}

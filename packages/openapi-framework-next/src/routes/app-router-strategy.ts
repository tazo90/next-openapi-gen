import fs from "fs";

import type { NodePath } from "@babel/traverse";
import * as t from "@babel/types";

import {
  measurePerformance,
  type GenerationPerformanceProfile,
} from "@workspace/openapi-core/core/performance.js";
import {
  collectRouteExportBindings,
  getUnresolvedRouteExportDiagnostic,
  hasRouteExport,
} from "@workspace/openapi-core/frameworks/shared/route-exports.js";
import type { RouterStrategy } from "@workspace/openapi-core/routes/router-strategy.js";
import { HTTP_METHODS } from "@workspace/openapi-core/routes/router-strategy.js";
import { inferResponsesForExports } from "@workspace/openapi-core/routes/typescript-response-inference.js";
import { traverse } from "@workspace/openapi-core/shared/babel-traverse.js";
import { parseTypeScriptFile } from "@workspace/openapi-core/shared/parse-typescript.js";
import type { DataTypes, OpenApiConfig } from "@workspace/openapi-core/shared/types.js";

import { analyzeHandler } from "./app-router-inference.js";

type CachedFileContent = {
  content: string;
  mtimeMs: number;
  size: number;
};

const moduleFileASTCache = new Map<string, t.File>();
const moduleFileContentCache = new Map<string, CachedFileContent>();

function isHttpMethod(exportName: string): boolean {
  return HTTP_METHODS.includes(exportName);
}

export class AppRouterStrategy implements RouterStrategy {
  private config: OpenApiConfig;
  private normalizedApiDir: string;
  private readonly fileASTCache: Map<string, t.File>;
  private readonly fileContentCache: Map<string, CachedFileContent>;

  constructor(
    config: OpenApiConfig,
    private readonly performanceProfile?: GenerationPerformanceProfile,
  ) {
    this.config = config;
    this.fileASTCache = moduleFileASTCache;
    this.fileContentCache = moduleFileContentCache;
    this.normalizedApiDir = config.apiDir
      .replaceAll("\\", "/")
      .replace(/^\.\//, "")
      .replace(/\/$/, "");
  }

  shouldProcessFile(fileName: string): boolean {
    return fileName === "route.ts" || fileName === "route.tsx";
  }

  precheckFile(filePath: string): boolean {
    if (this.isInPrivateFolder(filePath)) {
      return false;
    }

    const content = this.readFile(filePath);
    if (this.config.includeOpenApiRoutes && !content.includes("@openapi")) {
      return false;
    }

    return hasRouteExport(content, HTTP_METHODS);
  }

  processFile(
    filePath: string,
    addRoute: (method: string, filePath: string, dataTypes: DataTypes) => void,
  ): void {
    const ast = this.parseFile(filePath);
    const directRoutes: Array<{ method: string; dataTypes: DataTypes }> = [];
    const checkerCandidates: Array<{
      exportName: string;
      method: string;
      dataTypes: DataTypes;
      inferredQueryParamNames: string[];
      inferredResponseType: string;
    }> = [];

    measurePerformance(this.performanceProfile, "analyzeRouteFilesMs", () => {
      traverse(ast, {
        ExportNamedDeclaration: (path: NodePath<t.ExportNamedDeclaration>) => {
          for (const binding of collectRouteExportBindings(path, filePath, isHttpMethod)) {
            const method = binding.exportName;
            const unresolvedDiagnostic = getUnresolvedRouteExportDiagnostic(binding);
            const dataTypes = unresolvedDiagnostic
              ? {
                  ...binding.dataTypes,
                  diagnostics: [...(binding.dataTypes.diagnostics ?? []), unresolvedDiagnostic],
                }
              : binding.dataTypes;
            if (!binding.handlerNode) {
              directRoutes.push({ method, dataTypes });
              continue;
            }

            const handlerResult = this.analyzeHandler(dataTypes, binding.handlerNode);
            if (handlerResult.kind === "direct") {
              directRoutes.push({ method, dataTypes: handlerResult.dataTypes });
            } else {
              checkerCandidates.push({
                exportName: method,
                method,
                dataTypes: handlerResult.dataTypes,
                inferredQueryParamNames: handlerResult.inferredQueryParamNames,
                inferredResponseType: handlerResult.inferredResponseType,
              });
            }
          }
        },
      });
    });

    directRoutes.forEach(({ method, dataTypes }) => {
      addRoute(method, filePath, dataTypes);
    });

    if (checkerCandidates.length === 0) {
      return;
    }

    const checkerResponsesByExport = measurePerformance(
      this.performanceProfile,
      "typescriptResponseInferenceMs",
      () =>
        inferResponsesForExports(
          filePath,
          checkerCandidates.map((candidate) => candidate.exportName),
        ),
    );

    checkerCandidates.forEach(
      ({ exportName, method, dataTypes, inferredQueryParamNames, inferredResponseType }) => {
        const checkerResponses = checkerResponsesByExport.get(exportName) ?? {
          responses: [],
          diagnostics: [],
        };

        if (checkerResponses.responses.length > 0) {
          addRoute(method, filePath, {
            ...dataTypes,
            inferredResponses: checkerResponses.responses,
            ...(inferredQueryParamNames.length > 0 ? { inferredQueryParamNames } : {}),
            diagnostics: [...(dataTypes.diagnostics || []), ...checkerResponses.diagnostics],
          });
          return;
        }

        if (!inferredResponseType) {
          addRoute(method, filePath, {
            ...dataTypes,
            ...(inferredQueryParamNames.length > 0 ? { inferredQueryParamNames } : {}),
            diagnostics: [...(dataTypes.diagnostics || []), ...checkerResponses.diagnostics],
          });
          return;
        }

        addRoute(method, filePath, {
          ...dataTypes,
          responseType: inferredResponseType,
          ...(inferredQueryParamNames.length > 0 ? { inferredQueryParamNames } : {}),
          diagnostics: [...(dataTypes.diagnostics || []), ...checkerResponses.diagnostics],
        });
      },
    );
  }

  /**
   * Next.js opts `_folder` segments (and everything below them) out of routing.
   * Use `%5Ffolder` for a URL segment that starts with an underscore.
   */
  isInPrivateFolder(filePath: string): boolean {
    const normalizedPath = filePath.replaceAll("\\", "/");
    const apiDirIndex = normalizedPath.indexOf(this.normalizedApiDir);
    if (apiDirIndex === -1) {
      return false;
    }

    return normalizedPath
      .substring(apiDirIndex + this.normalizedApiDir.length)
      .split("/")
      .slice(0, -1)
      .some((segment) => segment.startsWith("_"));
  }

  getRoutePath(filePath: string): string {
    const normalizedPath = filePath.replaceAll("\\", "/");
    const apiDirIndex = normalizedPath.indexOf(this.normalizedApiDir);

    if (apiDirIndex === -1) {
      throw new Error(`Could not find apiDir "${this.config.apiDir}" in file path "${filePath}"`);
    }

    let relativePath = normalizedPath.substring(apiDirIndex + this.normalizedApiDir.length);

    // Remove the /route.ts or /route.tsx suffix
    relativePath = relativePath.replace(/\/route\.tsx?$/, "");

    if (!relativePath.startsWith("/")) {
      relativePath = "/" + relativePath;
    }

    relativePath = relativePath.replace(/\/$/, "");

    // Remove Next.js route groups (folders in parentheses like (authenticated))
    relativePath = relativePath.replace(/\/\([^)]+\)/g, "");

    // Strip parallel route segments (@folder)
    relativePath = relativePath.replace(/\/@[^/]+/g, "");

    // Strip intercepting route segments like (.)segment, (..)segment, (...segment)
    relativePath = relativePath.replace(/\/\(\.+[^)]*\)/g, "");

    // Optional catch-all routes [[...slug]] before required catch-all
    relativePath = relativePath.replace(/\/\[\[\.\.\.(.*?)\]\]/g, "/{$1}");

    // Handle catch-all routes before dynamic routes
    relativePath = relativePath.replace(/\/\[\.\.\.(.*?)\]/g, "/{$1}");

    // Convert Next.js dynamic route syntax to OpenAPI parameter syntax
    relativePath = relativePath.replace(/\/\[([^\]]+)\]/g, "/{$1}");

    // `%5F` is the URL-encoded underscore Next.js uses to escape private folders
    relativePath = relativePath.replace(/%5F/gi, "_");

    return relativePath || "/";
  }

  private analyzeHandler(
    dataTypes: DataTypes,
    handlerNode: t.Node,
  ): ReturnType<typeof analyzeHandler> {
    return analyzeHandler(dataTypes, handlerNode);
  }

  private readFile(filePath: string): string {
    const stat = fs.statSync(filePath);
    const cachedContent = this.fileContentCache.get(filePath);
    if (
      cachedContent &&
      cachedContent.mtimeMs === stat.mtimeMs &&
      cachedContent.size === stat.size
    ) {
      return cachedContent.content;
    }

    const content = measurePerformance(this.performanceProfile, "readRouteFilesMs", () =>
      fs.readFileSync(filePath, "utf-8"),
    );
    this.fileContentCache.set(filePath, {
      content,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    });
    this.fileASTCache.delete(filePath);
    return content;
  }

  private parseFile(filePath: string): t.File {
    const content = this.readFile(filePath);
    const cachedAst = this.fileASTCache.get(filePath);
    if (cachedAst) {
      return cachedAst;
    }

    const ast = measurePerformance(this.performanceProfile, "parseRouteFilesMs", () =>
      parseTypeScriptFile(content),
    );
    this.fileASTCache.set(filePath, ast);
    return ast;
  }
}

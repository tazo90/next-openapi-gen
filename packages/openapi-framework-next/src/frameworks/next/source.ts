import fs from "node:fs";
import path from "node:path";

import type { GenerationPerformanceProfile } from "@workspace/openapi-core/core/performance.js";
import type { DiscoveredRoute, FrameworkSource } from "@workspace/openapi-core/frameworks/types.js";
import {
  FrameworkKind,
  type DataTypes,
  type ResolvedOpenApiConfig,
} from "@workspace/openapi-core/shared/types.js";

import { AppRouterStrategy } from "../../routes/app-router-strategy.js";
import { PagesRouterStrategy } from "../../routes/pages-router-strategy.js";

const OPTIONAL_CATCH_ALL_FILE_RE = /\/\[\[\.\.\.[^\]/]+\]\](?:\/route|\/index)?\.tsx?$/;

class NextFrameworkSource implements FrameworkSource {
  private readonly strategy;

  constructor(
    public readonly config: ResolvedOpenApiConfig,
    performanceProfile?: GenerationPerformanceProfile,
  ) {
    this.strategy =
      config.framework.kind === FrameworkKind.Nextjs && config.framework.router === "pages"
        ? new PagesRouterStrategy(config, performanceProfile)
        : new AppRouterStrategy(config, performanceProfile);
  }

  public getScanRoots(): string[] {
    const roots = [this.config.apiDir];
    const resolvedApiDir = path.resolve(this.config.apiDir);
    const candidateRoots = [
      path.join(process.cwd(), "src", "app", "api"),
      path.join(process.cwd(), "app", "api"),
    ];

    candidateRoots.forEach((candidateRoot) => {
      const resolvedCandidate = path.resolve(candidateRoot);
      if (
        fs.existsSync(candidateRoot) &&
        resolvedCandidate !== resolvedApiDir &&
        !resolvedApiDir.startsWith(resolvedCandidate + path.sep) &&
        !roots.includes(candidateRoot)
      ) {
        roots.push(candidateRoot);
      }
    });

    return roots;
  }

  public shouldProcessFile(fileName: string): boolean {
    return this.strategy.shouldProcessFile(fileName);
  }

  public getRoutePath(filePath: string): string {
    return this.strategy.getRoutePath(filePath);
  }

  public precheckFile(filePath: string): boolean {
    return this.strategy.precheckFile(filePath);
  }

  public processFile(
    filePath: string,
    routePath: string = this.strategy.getRoutePath(filePath),
  ): DiscoveredRoute[] {
    const routes: DiscoveredRoute[] = [];
    // OpenAPI path parameters are always required, so an optional catch-all
    // (`[[...slug]]`) is documented as two paths: with and without the segment.
    const basePath = OPTIONAL_CATCH_ALL_FILE_RE.test(filePath.replaceAll("\\", "/"))
      ? routePath.replace(/\/\{[^}]+\}$/, "") || "/"
      : undefined;

    this.strategy.processFile(
      filePath,
      (method: string, processedFilePath: string, dataTypes: DataTypes) => {
        if (basePath !== undefined) {
          // Diagnostics and an explicit @operationId belong to the full path only.
          const {
            diagnostics: _diagnostics,
            operationId: _operationId,
            ...baseDataTypes
          } = dataTypes;
          routes.push({
            method,
            filePath: processedFilePath,
            routePath: basePath,
            dataTypes: baseDataTypes,
          });
        }
        routes.push({
          method,
          filePath: processedFilePath,
          routePath,
          dataTypes,
        });
      },
    );

    return routes;
  }
}

export function createNextFrameworkSource(
  config: ResolvedOpenApiConfig,
  performanceProfile?: GenerationPerformanceProfile,
): FrameworkSource {
  return new NextFrameworkSource(config, performanceProfile);
}

import path from "node:path";

import { isPathWithin } from "./path.js";

/** Where a named schema is declared: the module and the name it has there. */
export type SchemaDeclarationRef = {
  filePath: string;
  localName: string;
};

/** A component name handed out for a declaration. */
export type SchemaComponentAssignment = SchemaDeclarationRef & {
  componentName: string;
};

const UNINFORMATIVE_FILE_NAMES = new Set(["index", "route", "page", "schema", "schemas", "types"]);

/**
 * A module qualifier for a component name, derived from the module's path relative to the
 * deepest of `roots` that contains it (the cwd otherwise): `others/[otherId]/route.ts`
 * becomes `OthersOtherId`, `schemas/catalog.ts` becomes `Catalog`. It only depends on the
 * file path, so a renamed component keeps its name across runs and unrelated edits.
 */
export function getModuleQualifier(filePath: string, roots: readonly string[]): string {
  const absoluteFilePath = path.resolve(filePath);
  let base: string | undefined;
  for (const root of roots) {
    const absoluteRoot = path.resolve(root);
    if (
      isPathWithin(absoluteRoot, absoluteFilePath) &&
      absoluteRoot.length > (base?.length ?? -1)
    ) {
      base = absoluteRoot;
    }
  }

  const segments = path
    .relative(base ?? process.cwd(), absoluteFilePath)
    .split(/[\\/]/)
    .filter((segment) => segment !== "" && segment !== "..");
  const fileName = segments.pop() ?? "";
  const fileStem = fileName.replace(/\.[^.]+$/, "").replace(/\.d$/, "");
  if (fileStem && (!UNINFORMATIVE_FILE_NAMES.has(fileStem) || segments.length === 0)) {
    segments.push(fileStem);
  }

  const qualifier = segments
    .flatMap((segment) => segment.split(/[^A-Za-z0-9]+/))
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join("");
  return qualifier || "Module";
}

/**
 * Hands out one component name per declaration. The first declaration of a name keeps it;
 * a later, different declaration of the same name gets `<name>_<ModuleQualifier>` so two
 * schemas that only share a name are not merged into one component.
 */
export class SchemaComponentNames {
  constructor(
    private readonly roots: readonly string[],
    /** declaration key (`file#name`) -> component name */
    private readonly componentByDeclaration: Map<string, string> = new Map(),
    /** component name -> declaration */
    private readonly declarationByComponent: Map<string, SchemaDeclarationRef> = new Map(),
  ) {}

  public static declarationKey(filePath: string, localName: string): string {
    return `${path.resolve(filePath)}#${localName}`;
  }

  public get(filePath: string, localName: string): string | undefined {
    return this.componentByDeclaration.get(
      SchemaComponentNames.declarationKey(filePath, localName),
    );
  }

  public getDeclaration(componentName: string): SchemaDeclarationRef | undefined {
    return this.declarationByComponent.get(componentName);
  }

  /** The component name of a declaration, assigning one on first use. */
  public claim(filePath: string, localName: string): string {
    const existing = this.get(filePath, localName);
    if (existing) {
      return existing;
    }

    const declaration = { filePath: path.resolve(filePath), localName };
    let componentName = localName;
    if (this.declarationByComponent.has(componentName)) {
      const qualifiedName = `${localName}_${getModuleQualifier(filePath, this.roots)}`;
      componentName = qualifiedName;
      for (let suffix = 2; this.declarationByComponent.has(componentName); suffix += 1) {
        componentName = `${qualifiedName}${suffix}`;
      }
    }

    this.assign(declaration, componentName);
    return componentName;
  }

  /**
   * Points a declaration at the plain name's component instead of its own, for a
   * declaration that turned out to describe the same schema as the plain name's owner.
   */
  public mergeIntoPlainName(filePath: string, localName: string): void {
    const current = this.get(filePath, localName);
    if (!current || current === localName) {
      return;
    }

    this.declarationByComponent.delete(current);
    this.componentByDeclaration.set(
      SchemaComponentNames.declarationKey(filePath, localName),
      localName,
    );
  }

  /**
   * Re-applies names handed out in an earlier run, for work reused from a cache that
   * would otherwise not claim them, so later declarations get the same names as before.
   */
  public restore(assignments: Iterable<SchemaComponentAssignment>): void {
    for (const { componentName, ...declaration } of assignments) {
      if (
        !this.get(declaration.filePath, declaration.localName) &&
        !this.declarationByComponent.has(componentName)
      ) {
        this.assign(declaration, componentName);
      }
    }
  }

  private assign(declaration: SchemaDeclarationRef, componentName: string): void {
    this.componentByDeclaration.set(
      SchemaComponentNames.declarationKey(declaration.filePath, declaration.localName),
      componentName,
    );
    this.declarationByComponent.set(componentName, declaration);
  }
}

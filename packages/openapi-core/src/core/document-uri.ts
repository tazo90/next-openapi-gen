import path from "node:path";

export function relativizeDocumentUri(fromFile: string, toFile: string): string {
  const relativePath = path.relative(path.dirname(fromFile), toFile);
  return relativePath.startsWith(".") ? relativePath : `./${relativePath}`;
}

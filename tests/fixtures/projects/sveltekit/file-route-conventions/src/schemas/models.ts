export interface Item {
  id: number;
  name: string;
}

export interface FileEntry {
  path: string;
  size: number;
}

export interface SitemapEntry {
  loc: string;
}

export interface Health {
  status: "ok" | "degraded";
}

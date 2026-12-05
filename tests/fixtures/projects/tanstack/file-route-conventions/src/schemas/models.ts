export interface FileEntry {
  path: string;
  size: number;
}

export interface Post {
  id: string;
  title: string;
}

export interface PostInput {
  title: string;
}

export interface Page {
  title: string;
  body: string;
}

export interface Stats {
  requests: number;
}

export interface ScriptInfo {
  version: string;
}

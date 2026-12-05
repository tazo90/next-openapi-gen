export interface Session {
  userId: string;
  expiresAt: string;
}

export interface FileEntry {
  path: string;
  size: number;
}

export interface UserProfile {
  id: string;
  name: string;
}

export interface UserProfileInput {
  name: string;
}

export interface Page {
  title: string;
  body: string;
}

export interface SitemapEntry {
  loc: string;
}

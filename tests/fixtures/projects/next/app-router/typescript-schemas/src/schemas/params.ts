// Header names almost always contain `-`, so they need string-literal keys.
export interface ApiKeyHeaders {
  "x-api-key": string;
  "x-opt"?: string;
}

export interface SearchQuery {
  q: string;
  page?: number;
  extra: string;
}

export type PickQuery = Pick<SearchQuery, "q" | "page">;

export type OmitQuery = Omit<SearchQuery, "extra">;

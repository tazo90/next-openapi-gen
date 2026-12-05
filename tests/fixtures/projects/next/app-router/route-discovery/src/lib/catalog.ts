export type CatalogItem = {
  id: string;
  name: string;
  priceCents: number;
};

export type CreateCatalogItemBody = {
  name: string;
  priceCents: number;
};

export type HealthStatus = {
  status: string;
};

export type DocsPage = {
  title: string;
  body: string;
};

export type ProjectSummary = {
  id: string;
};

export type TaskSummary = {
  id: string;
};

export type IssuerMetadata = {
  issuer: string;
};

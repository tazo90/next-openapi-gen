export const ITEM_STATUSES = ["draft", "active", "archived"] as const;

export type ItemStatus = (typeof ITEM_STATUSES)[number];

export type Item = {
  id: string;
  name: string;
  status: ItemStatus;
};

export type Pagination = {
  page: number;
  pageSize: number;
  total: number;
};

export type ListResponse<T> = {
  data: T[];
  pagination: Pagination;
};

export type ItemListResponse = ListResponse<Item>;

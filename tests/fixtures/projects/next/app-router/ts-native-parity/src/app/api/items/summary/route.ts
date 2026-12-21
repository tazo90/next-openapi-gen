import { ITEM_STATUSES, type Item, type ListResponse } from "@/types/item";

/**
 * Summarize items by status
 * @tag Items
 * @openapi
 */
export async function GET() {
  const items: ListResponse<Item> = {
    data: [],
    pagination: { page: 1, pageSize: 20, total: 0 },
  };
  return Response.json({ statuses: ITEM_STATUSES, total: items.pagination.total }, { status: 200 });
}

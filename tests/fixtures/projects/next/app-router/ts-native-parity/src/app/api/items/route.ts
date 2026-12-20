import type { ItemListResponse } from "@/types/item";

/**
 * List items
 * @response ItemListResponse
 * @tag Items
 * @openapi
 */
export async function GET() {
  const body: ItemListResponse = {
    data: [],
    pagination: { page: 1, pageSize: 20, total: 0 },
  };
  return Response.json(body);
}

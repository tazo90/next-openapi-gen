import { NextResponse } from "next/server";

import type { CatalogItem, CreateCatalogItemBody } from "../../../../lib/catalog";

/**
 * List catalog items
 * @response CatalogItem[]
 */
async function listItems(): Promise<NextResponse<CatalogItem[]>> {
  return NextResponse.json([]);
}

/**
 * Create a catalog item
 * @body CreateCatalogItemBody
 * @response 201:CatalogItem
 */
async function createItem(request: Request) {
  const body = (await request.json()) as CreateCatalogItemBody;
  return NextResponse.json({ id: "item_1", ...body }, { status: 201 });
}

export { listItems as GET, createItem as POST };

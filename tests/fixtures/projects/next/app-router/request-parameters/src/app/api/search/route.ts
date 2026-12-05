import { NextResponse } from "next/server";

/**
 * Search items
 * @query SearchQuery
 * @header SearchHeaders
 * @response Item
 * @openapi
 */
export async function GET() {
  return NextResponse.json({ id: "1" });
}

/**
 * Sort items
 * @query SortQuery
 * @response Item
 * @openapi
 */
export async function POST() {
  return NextResponse.json({ id: "1" });
}

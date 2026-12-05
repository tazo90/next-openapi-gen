import { NextResponse } from "next/server";

/**
 * Get item
 * @pathParams ItemRouteParams
 * @response Item
 * @openapi
 */
export async function GET() {
  return NextResponse.json({ id: "123e4567-e89b-12d3-a456-426614174000" });
}

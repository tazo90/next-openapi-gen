import { NextResponse } from "next/server";

/**
 * Get session
 * @header SessionHeaders
 * @cookie SessionCookies
 * @examples header:{"x-request-id":"req-1"}
 * @examples cookie:session:"abc"
 * @response Item
 * @openapi
 */
export async function GET() {
  return NextResponse.json({ id: "1" });
}

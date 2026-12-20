import { NextResponse } from "next/server";

/**
 * Run report
 * @querystring ReportFilter as filter
 * @response Item
 * @openapi
 */
export async function GET() {
  return NextResponse.json({ id: "1" });
}

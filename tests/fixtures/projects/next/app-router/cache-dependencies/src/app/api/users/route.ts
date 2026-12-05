import { NextResponse } from "next/server";

/**
 * List users
 * @response UserSchema
 * @openapi
 */
export async function GET() {
  return NextResponse.json({});
}

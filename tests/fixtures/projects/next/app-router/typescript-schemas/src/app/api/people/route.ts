/**
 * Get a person
 * @response TPerson
 * @openapi
 */
export async function GET() {
  return Response.json({ home: "Utrecht" });
}

/**
 * Create users
 * @body TUser[]
 * @response 201:TUser[]
 * @openapi
 */
export async function POST() {
  return Response.json([], { status: 201 });
}

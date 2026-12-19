/**
 * Enums
 * @body Enums
 * @response Enums
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

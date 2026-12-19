/**
 * Bounds
 * @body Bounds
 * @response Bounds
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

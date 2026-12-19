/**
 * Described
 * @body Described
 * @response Described
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

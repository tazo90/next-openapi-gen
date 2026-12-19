/**
 * Transforms
 * @body Transforms
 * @response Transforms
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

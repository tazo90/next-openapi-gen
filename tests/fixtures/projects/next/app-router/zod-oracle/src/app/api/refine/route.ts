/**
 * Refine
 * @body Refine
 * @response Refine
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

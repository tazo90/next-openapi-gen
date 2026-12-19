/**
 * Loose
 * @body Loose
 * @response Loose
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

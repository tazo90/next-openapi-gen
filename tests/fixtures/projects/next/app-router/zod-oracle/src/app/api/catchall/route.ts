/**
 * Catchall
 * @body Catchall
 * @response Catchall
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

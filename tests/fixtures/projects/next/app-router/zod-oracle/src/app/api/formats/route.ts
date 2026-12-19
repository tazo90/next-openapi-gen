/**
 * Formats
 * @body Formats
 * @response Formats
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

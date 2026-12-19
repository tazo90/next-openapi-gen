/**
 * Defaulted
 * @body Defaulted
 * @response Defaulted
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

/**
 * Dates
 * @body Dates
 * @response Dates
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

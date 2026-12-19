/**
 * Records
 * @body Records
 * @response Records
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

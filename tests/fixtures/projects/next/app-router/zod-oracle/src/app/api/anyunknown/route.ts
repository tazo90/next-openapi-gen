/**
 * AnyUnknown
 * @body AnyUnknown
 * @response AnyUnknown
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

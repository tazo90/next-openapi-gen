/**
 * NullableObj
 * @body NullableObj
 * @response NullableObj
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

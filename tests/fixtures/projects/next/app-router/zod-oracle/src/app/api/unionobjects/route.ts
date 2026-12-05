/**
 * UnionObjects
 * @body UnionObjects
 * @response UnionObjects
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

/**
 * UnionPlain
 * @body UnionPlain
 * @response UnionPlain
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

/**
 * EnumOps
 * @body EnumOps
 * @response EnumOps
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

/**
 * PartialOption
 * @body PartialOption
 * @response PartialOption
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

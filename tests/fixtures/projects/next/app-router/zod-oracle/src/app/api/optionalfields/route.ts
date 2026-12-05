/**
 * OptionalFields
 * @body OptionalFields
 * @response OptionalFields
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

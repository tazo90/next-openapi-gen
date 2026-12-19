/**
 * NativeEnum
 * @body NativeEnum
 * @response NativeEnum
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

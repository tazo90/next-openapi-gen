/**
 * Brand
 * @body Brand
 * @response Brand
 */
export async function POST(request: Request) {
  return Response.json(await request.json());
}

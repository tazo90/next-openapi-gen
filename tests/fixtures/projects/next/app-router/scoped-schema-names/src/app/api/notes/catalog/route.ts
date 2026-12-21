import { noteInput } from "../../../../schemas/catalog";

/**
 * Add a catalog note
 * @body noteInput
 * @response noteInput
 * @openapi
 */
export async function POST(request: Request) {
  return Response.json(noteInput.parse(await request.json()));
}

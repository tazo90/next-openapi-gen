import { noteInput } from "../../../../schemas/billing";

/**
 * Add a billing note
 * @body noteInput
 * @response noteInput
 * @openapi
 */
export async function POST(request: Request) {
  return Response.json(noteInput.parse(await request.json()));
}

import { TicketUpdateSchema } from "@/schemas/valibot-schemas";
import { NextResponse, type NextRequest } from "next/server";
import * as v from "valibot";

/**
 * Update a support ticket
 * @description Assign, reply to, or resolve a ticket (uses a Valibot variant)
 * @response TicketSchema
 * @tag Support
 * @openapi
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ ticketId: string }> },
) {
  const { ticketId } = await params;
  const result = v.safeParse(TicketUpdateSchema, await request.json());
  if (!result.success) {
    return NextResponse.json({ error: "Invalid update" }, { status: 400 });
  }

  return NextResponse.json({ id: ticketId, action: result.output.action });
}

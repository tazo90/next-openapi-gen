import { CreateTicketSchema } from "@/schemas/valibot-schemas";
import { NextResponse, type NextRequest } from "next/server";
import * as v from "valibot";

/**
 * List support tickets
 * @description Filter tickets by status and priority (uses Valibot schemas)
 * @queryParams TicketQuerySchema
 * @response TicketListSchema
 * @tag Support
 * @openapi
 */
export async function GET() {
  return NextResponse.json({ items: [], nextCursor: null });
}

/**
 * Open a support ticket
 * @description The request body is inferred from the v.parse call
 * @response 201:Ticket
 * @tag Support
 * @openapi
 */
export async function POST(request: NextRequest) {
  const input = v.parse(CreateTicketSchema, await request.json());

  return NextResponse.json(
    {
      id: crypto.randomUUID(),
      subject: input.subject,
      priority: input.priority,
      status: "open",
      assigneeId: null,
      labels: [],
      messages: [
        {
          authorEmail: input.requesterEmail,
          body: input.message,
          sentAt: new Date().toISOString(),
        },
      ],
      createdAt: new Date().toISOString(),
    },
    { status: 201 },
  );
}

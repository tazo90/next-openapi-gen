import * as v from "valibot";

export const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"] as const;

export const TicketIdSchema = v.pipe(v.string(), v.uuid(), v.description("Ticket identifier"));

const TicketMessageSchema = v.object({
  authorEmail: v.pipe(v.string(), v.trim(), v.email()),
  body: v.pipe(v.string(), v.minLength(1), v.maxLength(5000)),
  sentAt: v.pipe(v.string(), v.isoTimestamp()),
});

export const TicketSchema = v.object({
  id: TicketIdSchema,
  subject: v.pipe(v.string(), v.minLength(3), v.maxLength(140), v.title("Subject")),
  priority: v.picklist(TICKET_PRIORITIES),
  status: v.picklist(["open", "pending", "resolved", "closed"]),
  assigneeId: v.nullable(v.pipe(v.string(), v.uuid())),
  labels: v.optional(v.array(v.pipe(v.string(), v.slug())), []),
  messages: v.array(TicketMessageSchema),
  createdAt: v.pipe(v.string(), v.isoTimestamp()),
});

export type Ticket = v.InferOutput<typeof TicketSchema>;

export const CreateTicketSchema = v.object({
  subject: v.pipe(v.string(), v.minLength(3), v.maxLength(140)),
  priority: v.optional(v.picklist(TICKET_PRIORITIES), "normal"),
  message: v.pipe(v.string(), v.minLength(1), v.maxLength(5000)),
  requesterEmail: v.pipe(v.string(), v.email()),
});

export const TicketUpdateSchema = v.variant("action", [
  v.object({ action: v.literal("assign"), assigneeId: TicketIdSchema }),
  v.object({ action: v.literal("reply"), body: v.pipe(v.string(), v.minLength(1)) }),
  v.object({ action: v.literal("resolve"), note: v.optional(v.string()) }),
]);

export const TicketQuerySchema = v.object({
  status: v.optional(v.picklist(["open", "pending", "resolved", "closed"])),
  priority: v.optional(v.picklist(TICKET_PRIORITIES)),
  limit: v.optional(
    v.pipe(v.string(), v.digits(), v.transform(Number), v.integer(), v.maxValue(100)),
  ),
});

export const TicketListSchema = v.object({
  items: v.array(TicketSchema),
  nextCursor: v.nullable(v.string()),
});

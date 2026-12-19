import { z } from "zod";

export const NullUnion = z.object({
  value: z.union([z.string(), z.number(), z.null()]),
  nothing: z.null(),
});

export const TraceHeaders = z.object({
  "X-Request-Id": z.string().uuid().optional().describe("Client-supplied request id"),
});

export const SearchFilter = z.object({
  status: z.enum(["active", "archived"]).optional(),
});

export const PageQuery = z.object({
  limit: z.coerce.number().int().optional(),
});

export const Subscription = z.object({
  callbackUrl: z.string().url(),
});

const SubscriptionEventPayload = z.object({
  type: z.literal("ping"),
});

export const Ok = z.object({ ok: z.boolean() });


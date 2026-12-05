import { z } from "zod";

// Used only as a nested component: its input and output shapes differ.
export const NotificationPrefsSchema = z.object({
  email: z.boolean().default(true),
  digest: z.enum(["daily", "weekly"]).optional(),
});

// Used as a request body and as a response.
export const SettingsSchema = z.object({
  theme: z.string().default("light"),
  pageSize: z.number().int().optional().default(20),
  locale: z.string(),
  nickname: z.string().optional(),
  notifications: NotificationPrefsSchema,
  // Sent as a string, parsed to a number.
  retention: z.string().pipe(z.coerce.number()),
});

// Input and output are the same, so it stays one component.
export const SettingsErrorSchema = z.object({
  message: z.string(),
});

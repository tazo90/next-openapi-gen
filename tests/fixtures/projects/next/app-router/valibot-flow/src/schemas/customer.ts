import * as v from "valibot";

export const ContactChannelSchema = v.union([v.literal("email"), v.literal("sms")]);

export const CustomerSchema = v.strictObject({
  email: v.pipe(v.string(), v.rfcEmail()),
  phone: v.nullable(v.pipe(v.string(), v.startsWith("+"))),
  preferredChannel: ContactChannelSchema,
  marketingOptIn: v.optional(v.boolean(), false),
  birthDate: v.exactOptional(v.pipe(v.string(), v.isoDate())),
  location: v.optional(v.tuple([v.number(), v.number()])),
  attribution: v.optional(
    v.pipe(v.object({ source: v.string() }), v.metadata({ title: "Attribution", "x-internal": true })),
  ),
});

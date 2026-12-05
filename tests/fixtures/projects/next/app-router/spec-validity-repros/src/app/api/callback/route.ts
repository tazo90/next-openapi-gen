/**
 * Callback whose payload schema is module-local
 * @body Subscription
 * @callback event {$request.body#/callbackUrl} SubscriptionEventPayload
 * @response Ok
 * @openapi
 */
export async function POST() {
  return Response.json({ ok: true });
}

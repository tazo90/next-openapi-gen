import { invoiceSchema } from "../../../schemas/billing";

/**
 * List invoices
 * @response invoiceSchema
 * @openapi
 */
export async function GET() {
  return Response.json(invoiceSchema.parse({}));
}

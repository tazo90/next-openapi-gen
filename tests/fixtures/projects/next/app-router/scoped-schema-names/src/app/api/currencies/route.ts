import { currenciesResponseSchema, currencySchema } from "../../../schemas/catalog";

/**
 * List currencies
 * @response currenciesResponseSchema
 * @openapi
 */
export async function GET() {
  return Response.json(currenciesResponseSchema.parse({ data: [] }));
}

/**
 * Get the default currency
 * @response currencySchema
 * @openapi
 */
export async function POST() {
  return Response.json(currencySchema.parse({ code: "EUR", name: "Euro" }));
}

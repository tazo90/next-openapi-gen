/**
 * URL-encoded underscore folder: routed as /_well-known
 * @response IssuerMetadata
 */
export async function GET() {
  return Response.json({ issuer: "https://example.com" });
}

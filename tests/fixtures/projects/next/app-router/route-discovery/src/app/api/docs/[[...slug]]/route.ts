/**
 * Read a documentation page
 * @response DocsPage
 */
export async function GET() {
  return Response.json({ title: "Docs", body: "" });
}

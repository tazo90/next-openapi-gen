/**
 * Private folder: Next.js never routes this file.
 */
export async function POST() {
  return Response.json({ synced: true });
}

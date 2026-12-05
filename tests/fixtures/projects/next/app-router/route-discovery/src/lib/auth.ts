type RouteHandler = (request: Request) => Promise<Response>;

/** Stand-in for NextAuth(): returns one handler that serves several methods. */
export function createAuthHandlers(): { GET: RouteHandler; POST: RouteHandler } {
  const handler: RouteHandler = async () => Response.json({ session: null });
  return { GET: handler, POST: handler };
}

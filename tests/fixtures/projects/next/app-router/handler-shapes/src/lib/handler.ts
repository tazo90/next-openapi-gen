export type Handler = (request: Request) => Promise<Response> | Response;

export function withAuth(handler: Handler): Handler {
  return async (request) => {
    if (!request.headers.get("authorization")) {
      return new Response(null, { status: 401 });
    }
    return handler(request);
  };
}

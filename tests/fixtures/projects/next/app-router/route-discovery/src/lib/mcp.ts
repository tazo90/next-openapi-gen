/** Stand-in for an MCP server object that exposes a single fetch handler. */
export const mcpServer = {
  fetch: async (_request: Request): Promise<Response> => Response.json({ jsonrpc: "2.0" }),
};

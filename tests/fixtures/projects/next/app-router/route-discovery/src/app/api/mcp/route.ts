import { mcpServer } from "../../../lib/mcp";

/**
 * MCP transport
 */
export const { fetch: GET, fetch: POST } = mcpServer;

/**
 * The public MCP server (the backend's `POST /mcp/public`, served on its own domain), shown on
 * the landing page so a visitor's AI client can use the background.
 */
export const MCP_SERVER_NAME = 'ray-manguino';
export const MCP_URL = 'https://mcp.ray-manguino.dev/mcp/public';
export const MCP_ADD_COMMAND = `claude mcp add --transport http ${MCP_SERVER_NAME} ${MCP_URL}`;

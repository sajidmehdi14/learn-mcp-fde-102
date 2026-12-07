import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { registerTools } from "./tools.js";

// The handler holds no request data, so it is safe to build once when the Worker starts.
// The factory runs on every request and builds a fresh McpServer, so nothing from one
// request (or one user) can leak into another. Anything that must last between calls
// belongs in a store such as KV or Neon, never in module scope.
const mcpHandler = createMcpHandler(() => {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "0.1.0" });
  registerTools(server);
  return server;
});

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }
    return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

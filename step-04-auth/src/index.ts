import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { auth } from "./auth.js";
import { handlePage } from "./pages.js";
import { registerPrompts } from "./prompts.js";
import { registerResources } from "./resources.js";
import { registerTools } from "./tools.js";

// The handler holds no request data, so it is safe to build once when the Worker starts.
// The factory runs on every request and builds a fresh McpServer, so nothing from one
// request (or one user) can leak into another. Anything that must last between calls
// belongs in a store such as KV or Neon, never in module scope.
const mcpHandler = createMcpHandler(() => {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "0.1.0" });
  // The tools get the handler's notifier, so create_note and delete_note can announce changes
  // to clients holding a subscriptions/listen stream open on this handler. (The factory only
  // runs per request, after mcpHandler exists, so referring to it here is safe.)
  registerTools(server, mcpHandler.notify);
  registerResources(server);
  registerPrompts(server);
  return server;
});

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") {
      // Prompt 5 puts the access-token check in front of this.
      return mcpHandler(request, env, ctx);
    }
    // Better Auth: sign-in and sign-up, companies, the OAuth endpoints (/api/auth/oauth2/*),
    // the public signing keys (/api/auth/jwks), and the discovery documents Claude and
    // ChatGPT read first (/.well-known/oauth-protected-resource and
    // /.well-known/oauth-authorization-server).
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }
    const page = await handlePage(request, auth);
    if (page) return page;
    return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

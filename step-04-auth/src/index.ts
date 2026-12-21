import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { auth } from "./auth.js";
import { callerFrom, resolveCaller, toAuthInfo } from "./caller.js";
import { handlePage } from "./pages.js";
import { registerPrompts } from "./prompts.js";
import { registerResources } from "./resources.js";
import { registerTools } from "./tools.js";

// The handler holds no request data, so it is safe to build once when the Worker starts.
// The factory runs on every request and builds a fresh McpServer, so nothing from one
// request (or one user) can leak into another. Anything that must last between calls
// belongs in a store such as KV or Neon, never in module scope.
const mcpHandler = createMcpHandler((context) => {
  // The verified caller (user, company, current role), put on the request by the guard below.
  const caller = callerFrom(context);
  const server = new McpServer({ name: "learn-mcp-step-04", version: "0.1.0" });
  // The tools get the handler's notifier, so create_note and delete_note can announce changes
  // to clients holding a subscriptions/listen stream open on this handler. (The factory only
  // runs per request, after mcpHandler exists, so referring to it here is safe.)
  registerTools(server, mcpHandler.notify, caller);
  registerResources(server, caller);
  registerPrompts(server);
  return server;
});

// The MCP endpoint is an OAuth "protected resource". Its URL is the audience every access
// token must name, so a token issued for another server is refused here.
const MCP_RESOURCE = `${env.BETTER_AUTH_URL}/mcp`;

// The guard in front of /mcp. requireMcpAuth checks the access token's signature (against
// our own signing keys), issuer, audience and expiry. With no token, or a bad one, it answers
// 401 with a WWW-Authenticate header pointing at /.well-known/oauth-protected-resource,
// which is how Claude and ChatGPT discover where to sign the user in.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    const lookup = await resolveCaller(env.DB, claims);
    if (!lookup.ok) return forbidden(lookup.reason);
    const token = request.headers.get("Authorization")!.replace(/^Bearer\s+/i, "");
    return mcpHandler.fetch(request, { authInfo: toAuthInfo(token, claims, lookup.caller) });
  },
  { resource: MCP_RESOURCE, issuer: `${env.BETTER_AUTH_URL}/api/auth` },
);

// A valid token whose user is no longer in the company it names. Signing in again won't help
// until they are re-added, so this is 403, not 401.
function forbidden(reason: string): Response {
  const message =
    reason === "not_a_member"
      ? "You are no longer a member of the company this connection was made for. Ask an admin to add you back, or reconnect and choose another company."
      : "This access token doesn't name a user and a company. Reconnect the server to sign in again.";
  return Response.json({ error: "forbidden", reason, message }, { status: 403 });
}

// Browser-based clients (such as the MCP Inspector) can only read a 401's WWW-Authenticate
// header if CORS exposes it. The MCP handler adds CORS headers to its own answers; this adds
// them to the guard's 401 and 403 answers too.
function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
  return new Response(response.body, { status: response.status, headers });
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") {
      // A CORS preflight carries no token by design; the MCP handler answers it.
      if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
      const response = await protectedMcp(request);
      return response.status === 401 || response.status === 403 ? withCors(response) : response;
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

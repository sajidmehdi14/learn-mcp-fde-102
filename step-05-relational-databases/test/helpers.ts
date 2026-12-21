import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { copyDemoCompany } from "../db/seed.js";
import { withDb } from "../src/db.js";

// Shared test helpers: a tiny browser, sign-up, and the full OAuth flow an MCP client runs,
// so tests can call /mcp with a real access token. In tests BETTER_AUTH_URL is
// http://localhost:5173 (cloudflare.config.ts, "test" mode).

function defaultExport() {
  const handler = exports.default;
  if (!handler) throw new Error("src/index.ts has no default export");
  return handler;
}
export const worker = defaultExport();
export const BASE = "http://localhost:5173";
export const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
export const PASSWORD = "test-password-123";

// Keeps cookies and never follows redirects, so tests can check where they point.
export class Browser {
  private cookies = new Map<string, string>();
  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Origin", BASE);
    if (this.cookies.size) headers.set("Cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await worker.fetch(new Request(BASE + path, { ...init, headers, redirect: "manual" }));
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair!.indexOf("=");
      this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    return response;
  }
  post(path: string, body: Record<string, unknown>) {
    return this.fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }
}

let counter = 0;
export async function signUp(browser = new Browser()) {
  const email = `user${++counter}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const response = await browser.post("/api/auth/sign-up/email", { name: `User ${counter}`, email, password: PASSWORD });
  expect(response.status).toBe(200);
  const { user } = (await response.json()) as { user: { id: string } };
  const companies = (await (await browser.fetch("/api/auth/organization/list")).json()) as { id: string }[];
  return { browser, email, userId: user.id, orgId: companies[0]!.id };
}

export async function pkce() {
  const verifier = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(48)))).replace(/[+/=]/g, "x");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { verifier, challenge };
}

export function decodeJwt(token: string): Record<string, unknown> {
  const payload = token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(payload));
}

// Registers a client through the DCR fallback and returns its client_id.
export async function registerClient(browser = new Browser(), redirectUris = [CALLBACK]) {
  const registered = await browser.post("/api/auth/oauth2/register", {
    client_name: "Test client",
    redirect_uris: redirectUris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  expect(registered.status).toBe(201);
  return ((await registered.json()) as { client_id: string }).client_id;
}

// Exchanges an authorization code (or a refresh token) at the token endpoint.
export function tokenRequest(fields: Record<string, string>) {
  return worker.fetch(`${BASE}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
}

// Runs what Claude does when the user adds the connector: register (the DCR fallback),
// authorize with PKCE, sign in, consent, and exchange the code. Returns the access token.
// With no email, it signs up a brand-new user first.
export async function connect(email?: string, options: { resource?: string | null } = {}) {
  const resource = options.resource === undefined ? `${BASE}/mcp` : options.resource;
  const { clientId, verifier, callback, consentPage, email: who } = await authorizeCode(email, { resource });
  const token = await tokenRequest({
    grant_type: "authorization_code",
    code: callback.searchParams.get("code")!,
    redirect_uri: CALLBACK,
    client_id: clientId,
    code_verifier: verifier,
    ...(resource ? { resource } : {}),
  });
  expect(token.status).toBe(200);
  const tokens = (await token.json()) as { access_token: string; refresh_token?: string; id_token?: string };
  return { email: who, clientId, tokens, accessToken: tokens.access_token, claims: tokens.access_token.split(".").length === 3 ? decodeJwt(tokens.access_token) : {}, callback, consentPage };
}

// Everything connect() does up to (not including) the token exchange: the callback URL
// carries the authorization code. Tests use it to try bad exchanges.
export async function authorizeCode(email?: string, options: { resource?: string | null } = {}) {
  const resource = options.resource === undefined ? `${BASE}/mcp` : options.resource;
  if (!email) email = (await signUp()).email;
  const browser = new Browser();
  const clientId = await registerClient(browser);

  const { verifier, challenge } = await pkce();
  const authorize = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    scope: "openid profile email offline_access",
    state: "abc",
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(resource ? { resource } : {}),
  });
  const toLogin = await browser.fetch(`/api/auth/oauth2/authorize?${authorize}`);
  expect(toLogin.status).toBe(302);
  const login = new URL(toLogin.headers.get("Location")!, BASE);
  expect(login.pathname).toBe("/sign-in");

  const signIn = await browser.post("/api/auth/sign-in/email", { email, password: PASSWORD, oauth_query: login.search.slice(1) });
  const toConsent = new URL(((await signIn.json()) as { url: string }).url, BASE);
  expect(toConsent.pathname).toBe("/consent");
  const consentPage = await browser.fetch(`/consent${toConsent.search}`);

  const consent = await browser.post("/api/auth/oauth2/consent", { accept: true, oauth_query: toConsent.search.slice(1) });
  const callback = new URL(((await consent.json()) as { url: string }).url);
  return { email, browser, clientId, verifier, callback, consentPage };
}

// Every request carries the protocol version and client details itself (2026-07-28 spec).
export const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

// One JSON-RPC request to /mcp, with or without a token.
export function mcpPost(token: string | null, id: number, method: string, params: Record<string, unknown> = {}, name?: string) {
  return worker.fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      // A real HTTP request always has a Host header, and the handler refuses requests
      // without one (it guards against DNS rebinding). An in-runtime fetch doesn't add it.
      Host: "localhost:5173",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(name ? { "Mcp-Name": name } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }),
  });
}

export type ToolResult = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };

// Calls one tool through /mcp with a real access token, as Claude or ChatGPT would.
export async function callTool(token: string, tool: string, args: Record<string, unknown> = {}, id = 1): Promise<ToolResult> {
  const response = await mcpPost(token, id, "tools/call", { name: tool, arguments: args }, tool);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { id: number; result: ToolResult };
  // The JSON-RPC id must match, so no answer was swapped with another request's.
  expect(body.id).toBe(id);
  return body.result;
}

// A new user whose company has the demo sales data copied in (db/seed.ts).
export async function seededUser() {
  const user = await connect();
  const orgId = user.claims["https://stockroom.example/org_id"] as string;
  await withDb(env.DATABASE_URL, (db) => copyDemoCompany(db, orgId));
  return { ...user, orgId };
}

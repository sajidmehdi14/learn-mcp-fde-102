import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth-config.js";
import { isLocalOrPrivateHost } from "../src/cimd-fetch.js";

// The sign-in side of the server, tested the way Claude or ChatGPT use it: discovery,
// sign-up, the OAuth authorization-code flow with PKCE, and the token it issues.
// In tests BETTER_AUTH_URL is http://localhost:5173 (cloudflare.config.ts, "test" mode).

function defaultExport() {
  const handler = exports.default;
  if (!handler) throw new Error("src/index.ts has no default export");
  return handler;
}
const worker = defaultExport();
const BASE = "http://localhost:5173";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

// A tiny browser: keeps cookies, never follows redirects (so we can check where they go).
class Browser {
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
async function signUp(browser = new Browser()) {
  const email = `user${++counter}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const response = await browser.post("/api/auth/sign-up/email", { name: `User ${counter}`, email, password: "test-password-123" });
  expect(response.status).toBe(200);
  return { browser, email };
}

async function pkce() {
  const verifier = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(48)))).replace(/[+/=]/g, "x");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { verifier, challenge };
}

function decodeJwt(token: string): Record<string, unknown> {
  const payload = token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(payload));
}

describe("discovery", () => {
  it("publishes protected-resource metadata that points to our authorization server", async () => {
    const response = await worker.fetch(`${BASE}/.well-known/oauth-protected-resource`);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.resource).toBe(`${BASE}/mcp`);
    expect(body.authorization_servers).toEqual([`${BASE}/api/auth`]);
  });

  it("advertises CIMD, PKCE S256 and the DCR fallback", async () => {
    const response = await worker.fetch(`${BASE}/.well-known/oauth-authorization-server/api/auth`);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.client_id_metadata_document_supported).toBe(true);
    expect(body.code_challenge_methods_supported).toEqual(["S256"]);
    expect(body.registration_endpoint).toBe(`${BASE}/api/auth/oauth2/register`);
  });
});

describe("companies", () => {
  it("gives a new user a personal company, with them as admin, and selects it", async () => {
    const { browser } = await signUp();
    const companies = (await (await browser.fetch("/api/auth/organization/list")).json()) as { id: string }[];
    expect(companies).toHaveLength(1);
    const session = (await (await browser.fetch("/api/auth/get-session")).json()) as { session: { activeOrganizationId: string } };
    expect(session.session.activeOrganizationId).toBe(companies[0]!.id);
    const member = (await (await browser.fetch("/api/auth/organization/get-active-member")).json()) as { role: string };
    expect(member.role).toBe("admin");
  });

  it("does not create a second company when the user signs in again", async () => {
    const { email } = await signUp();
    const again = new Browser();
    expect((await again.post("/api/auth/sign-in/email", { email, password: "test-password-123" })).status).toBe(200);
    const companies = (await (await again.fetch("/api/auth/organization/list")).json()) as unknown[];
    expect(companies).toHaveLength(1);
  });
});

describe("OAuth sign-in from an MCP client", () => {
  it("runs register → authorize → sign in → consent → token, and the token names the user and company", async () => {
    // A user who already has an account.
    const { email } = await signUp();
    const companyId = await (async () => {
      const b = new Browser();
      await b.post("/api/auth/sign-in/email", { email, password: "test-password-123" });
      return ((await (await b.fetch("/api/auth/organization/list")).json()) as { id: string }[])[0]!.id;
    })();

    // The client registers (the DCR fallback; CIMD needs a real HTTPS document).
    const browser = new Browser();
    const registered = await browser.post("/api/auth/oauth2/register", {
      client_name: "Test client",
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
    expect(registered.status).toBe(201);
    const clientId = ((await registered.json()) as { client_id: string }).client_id;

    // Authorize: no session yet, so Better Auth sends the browser to our sign-in page.
    const { verifier, challenge } = await pkce();
    const authorize = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: CALLBACK,
      scope: "openid profile email offline_access",
      state: "abc",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${BASE}/mcp`,
    });
    const toLogin = await browser.fetch(`/api/auth/oauth2/authorize?${authorize}`);
    expect(toLogin.status).toBe(302);
    const login = new URL(toLogin.headers.get("Location")!, BASE);
    expect(login.pathname).toBe("/sign-in");

    // Sign in on that page; Better Auth continues to the consent page.
    const signIn = await browser.post("/api/auth/sign-in/email", {
      email,
      password: "test-password-123",
      oauth_query: login.search.slice(1),
    });
    const toConsent = new URL(((await signIn.json()) as { url: string }).url, BASE);
    expect(toConsent.pathname).toBe("/consent");

    // The consent page shows the app's callback host; the user allows.
    const consentPage = await browser.fetch(`/consent${toConsent.search}`);
    expect(consentPage.status).toBe(200);
    expect(await consentPage.text()).toContain("claude.ai");
    const consent = await browser.post("/api/auth/oauth2/consent", { accept: true, oauth_query: toConsent.search.slice(1) });
    const callback = new URL(((await consent.json()) as { url: string }).url);
    expect(callback.origin + callback.pathname).toBe(CALLBACK);
    expect(callback.searchParams.get("state")).toBe("abc");

    // Exchange the code for tokens.
    const token = await browser.fetch("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: callback.searchParams.get("code")!,
        redirect_uri: CALLBACK,
        client_id: clientId,
        code_verifier: verifier,
        resource: `${BASE}/mcp`,
      }),
    });
    expect(token.status).toBe(200);
    const tokens = (await token.json()) as { access_token: string; refresh_token?: string };
    expect(tokens.refresh_token).toBeTruthy();

    const claims = decodeJwt(tokens.access_token);
    expect(claims.iss).toBe(`${BASE}/api/auth`);
    expect(claims.aud).toContain(`${BASE}/mcp`);
    expect(claims[ORG_CLAIM]).toBe(companyId);
    expect(typeof claims.sub).toBe("string");
  });

  it("refuses a consent page whose signed query was changed", async () => {
    const { browser } = await signUp();
    const response = await browser.fetch("/consent?client_id=evil&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&sig=forged");
    expect(response.status).toBe(400);
  });
});

describe("CIMD fetcher host check", () => {
  it.each(["localhost", "app.localhost", "printer.local", "10.0.0.5", "127.0.0.1", "169.254.169.254", "172.20.1.1", "192.168.1.10", "[::1]", "[fd00::1]", "[::ffff:127.0.0.1]"])(
    "refuses %s",
    (host) => expect(isLocalOrPrivateHost(host)).toBe(true),
  );
  it.each(["chatgpt.com", "claude.ai", "8.8.8.8", "172.32.0.1"])("allows %s", (host) => expect(isLocalOrPrivateHost(host)).toBe(false));
});

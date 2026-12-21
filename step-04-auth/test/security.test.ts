import { afterEach, describe, expect, it, vi } from "vitest";
import { assertStrongSecret } from "../src/auth-config.js";
import { CimdFetchRefused, fetchClientMetadataResource } from "../src/cimd-fetch.js";
import { authorizeCode, BASE, Browser, CALLBACK, connect, mcpPost, PASSWORD, pkce, registerClient, signUp, tokenRequest, worker } from "./helpers.js";

// The prompt 8 security review, as tests: token validation, redirect URIs, cross-site
// requests (CORS and CSRF) and the CIMD fetcher. Each test names the attack it stops.

describe("token validation", () => {
  it("refuses the ID token as an access token (same signing key, but its audience is the client)", async () => {
    const { tokens } = await connect();
    expect(tokens.id_token).toBeTruthy();
    const response = await mcpPost(tokens.id_token!, 1, "tools/list");
    expect(response.status).toBe(401);
  });

  it("refuses an authorization code exchanged without the right PKCE verifier", async () => {
    const { clientId, callback } = await authorizeCode();
    const { verifier: wrongVerifier } = await pkce();
    const response = await tokenRequest({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      redirect_uri: CALLBACK,
      client_id: clientId,
      code_verifier: wrongVerifier,
      resource: `${BASE}/mcp`,
    });
    expect(response.status).toBe(400);
  });

  it("refuses to exchange the same authorization code twice", async () => {
    const { clientId, verifier, callback } = await authorizeCode();
    const fields = {
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      redirect_uri: CALLBACK,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${BASE}/mcp`,
    };
    expect((await tokenRequest(fields)).status).toBe(200);
    expect((await tokenRequest(fields)).status).toBe(400);
  });

  it("rotates refresh tokens and refuses a used one", async () => {
    const { clientId, tokens } = await connect();
    const refresh = { grant_type: "refresh_token", refresh_token: tokens.refresh_token!, client_id: clientId, resource: `${BASE}/mcp` };
    const first = await tokenRequest(refresh);
    expect(first.status).toBe(200);
    const rotated = (await first.json()) as { refresh_token: string; access_token: string };
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token);
    expect((await mcpPost(rotated.access_token, 1, "tools/list")).status).toBe(200);
    // Replaying the old refresh token is what a thief would do.
    expect((await tokenRequest(refresh)).status).toBe(400);
  });
});

describe("redirect URIs", () => {
  async function authorizeWith(redirectUri: string) {
    const browser = new Browser();
    const clientId = await registerClient(browser);
    const { challenge } = await pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "openid",
      state: "abc",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${BASE}/mcp`,
    });
    return browser.fetch(`/api/auth/oauth2/authorize?${query}`);
  }

  it("never sends the browser to a redirect URI the client didn't register", async () => {
    const response = await authorizeWith("https://evil.example/callback");
    // The error goes to our own error page, never to the unregistered address.
    expect(response.headers.get("Location")).toBe(`${BASE}/api/auth/error?error=invalid_redirect&error_description=invalid+redirect+uri`);
  });

  it("matches the registered URI exactly, not by prefix", async () => {
    const response = await authorizeWith(`${CALLBACK}/../../evil`);
    expect(response.headers.get("Location")).toContain(`${BASE}/api/auth/error?error=invalid_redirect`);
  });

  it("refuses a code exchange whose redirect_uri differs from the authorize request", async () => {
    const { clientId, verifier, callback } = await authorizeCode();
    const response = await tokenRequest({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      redirect_uri: "https://evil.example/callback",
      client_id: clientId,
      code_verifier: verifier,
      resource: `${BASE}/mcp`,
    });
    expect(response.status).toBe(400);
  });
});

describe("cross-site requests", () => {
  it("refuses a cookie-authenticated request from another site's page (CSRF)", async () => {
    const { email } = await signUp();
    const response = await worker.fetch(`${BASE}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(response.status).toBe(403);
  });

  it("lets browsers read /mcp errors, but never with cookies (no Allow-Credentials)", async () => {
    const response = await mcpPost(null, 1, "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull();
  });

  it("forbids our sign-in pages from being framed by another site (clickjacking)", async () => {
    const response = await worker.fetch(`${BASE}/sign-in`);
    expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });
});

describe("secret handling", () => {
  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["too short", "short-secret"],
    ["the .dev.vars.example placeholder", "replace-with-a-random-32-byte-secret"],
    ["Better Auth's public default", "better-auth-secret-12345678901234567890"],
  ])("refuses to start with a %s secret", (_label, secret) => {
    expect(() => assertStrongSecret(secret)).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("accepts a random 32-byte secret", () => {
    const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    expect(assertStrongSecret(secret)).toBe(secret);
  });
});

describe("CIMD fetcher", () => {
  const DOC = "https://client.example/oauth/client.json";
  afterEach(() => vi.restoreAllMocks());

  function upstreamAnswers(status: number) {
    return vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status, headers: status >= 300 && status < 400 && status !== 304 ? { Location: "http://169.254.169.254/latest/meta-data" } : {} }),
    );
  }

  it.each([301, 302, 303, 307, 308])("refuses a %i redirect instead of following it", async (status) => {
    const spy = upstreamAnswers(status);
    await expect(fetchClientMetadataResource(DOC)).rejects.toBeInstanceOf(CimdFetchRefused);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
  });

  it("lets 304 Not Modified through, so the plugin can revalidate its cached document", async () => {
    upstreamAnswers(304);
    const response = await fetchClientMetadataResource(DOC, { headers: { "If-None-Match": '"v1"' } });
    expect(response.status).toBe(304);
  });

  it("passes the plugin's revalidation header to the upstream request", async () => {
    const spy = upstreamAnswers(200);
    await fetchClientMetadataResource(DOC, { headers: { "If-None-Match": '"v1"' } });
    expect(new Headers(spy.mock.calls[0]![1]!.headers).get("If-None-Match")).toBe('"v1"');
  });

  it.each([
    ["plain http", "http://client.example/client.json"],
    ["credentials in the URL", "https://user:pass@client.example/client.json"],
    ["a private address", "https://10.0.0.5/client.json"],
    ["the cloud metadata address", "https://169.254.169.254/client.json"],
  ])("refuses %s without making a request", async (_label, url) => {
    const spy = upstreamAnswers(200);
    await expect(fetchClientMetadataResource(url)).rejects.toBeInstanceOf(CimdFetchRefused);
    expect(spy).not.toHaveBeenCalled();
  });
});

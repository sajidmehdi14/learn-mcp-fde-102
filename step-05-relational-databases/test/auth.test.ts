import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth-config.js";
import { resolveCaller } from "../src/caller.js";
import { isLocalOrPrivateHost } from "../src/cimd-fetch.js";
import { BASE, Browser, CALLBACK, connect, mcpPost, PASSWORD, signUp, worker } from "./helpers.js";

// The sign-in side of the server, tested the way Claude or ChatGPT use it: discovery,
// sign-up, the OAuth flow, the token it issues, and the guard in front of /mcp.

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
    const { browser, orgId } = await signUp();
    const session = (await (await browser.fetch("/api/auth/get-session")).json()) as { session: { activeOrganizationId: string } };
    expect(session.session.activeOrganizationId).toBe(orgId);
    const member = (await (await browser.fetch("/api/auth/organization/get-active-member")).json()) as { role: string };
    expect(member.role).toBe("admin");
  });

  it("does not create a second company when the user signs in again", async () => {
    const { email } = await signUp();
    const again = new Browser();
    expect((await again.post("/api/auth/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
    const companies = (await (await again.fetch("/api/auth/organization/list")).json()) as unknown[];
    expect(companies).toHaveLength(1);
  });
});

describe("OAuth sign-in from an MCP client", () => {
  it("runs register → authorize → sign in → consent → token, and the token names the user and company", async () => {
    const user = await signUp();
    const { tokens, claims, callback, consentPage } = await connect(user.email);

    expect(consentPage.status).toBe(200);
    expect(await consentPage.text()).toContain("claude.ai"); // shows where the answer goes
    expect(callback.origin + callback.pathname).toBe(CALLBACK);
    expect(callback.searchParams.get("state")).toBe("abc");
    expect(tokens.refresh_token).toBeTruthy();

    expect(claims.iss).toBe(`${BASE}/api/auth`);
    expect(claims.aud).toContain(`${BASE}/mcp`);
    expect(claims.sub).toBe(user.userId);
    expect(claims[ORG_CLAIM]).toBe(user.orgId);
  });

  it("refuses a consent page whose signed query was changed", async () => {
    const { browser } = await signUp();
    const response = await browser.fetch("/consent?client_id=evil&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&sig=forged");
    expect(response.status).toBe(400);
  });
});

describe("the /mcp guard", () => {
  it("answers 401 with discovery info when there is no token", async () => {
    const response = await mcpPost(null, 1, "tools/list");
    expect(response.status).toBe(401);
    const challenge = response.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource`);
    // Browser-based clients must be able to read that header.
    expect(response.headers.get("Access-Control-Expose-Headers")).toContain("WWW-Authenticate");
  });

  it("answers 401 for a token that isn't ours", async () => {
    const { accessToken } = await connect();
    const [header, payload] = accessToken.split(".");
    const forged = `${header}.${payload}.${"A".repeat(86)}`; // right shape, wrong signature
    expect((await mcpPost(forged, 1, "tools/list")).status).toBe(401);
    expect((await mcpPost("not-a-jwt", 1, "tools/list")).status).toBe(401);
  });

  it("answers 401 for a token that wasn't issued for this MCP server", async () => {
    // A client that leaves out resource=<our /mcp URL> gets a token that isn't bound to
    // /mcp (an opaque one). It must not open /mcp: that is the audience check (RFC 8707).
    const { accessToken } = await connect(undefined, { resource: null });
    const response = await mcpPost(accessToken, 1, "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  it("lets a valid token through", async () => {
    const { accessToken } = await connect();
    const response = await mcpPost(accessToken, 1, "tools/list");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { tools: unknown[] } };
    expect(body.result.tools.length).toBeGreaterThan(0);
  });

  it("answers 403 on the very next call once the user is removed from the company", async () => {
    const { accessToken, claims } = await connect();
    expect((await mcpPost(accessToken, 1, "tools/list")).status).toBe(200);
    await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ?1`).bind(claims.sub).run();
    const response = await mcpPost(accessToken, 2, "tools/list");
    expect(response.status).toBe(403);
    expect(((await response.json()) as { reason: string }).reason).toBe("not_a_member");
  });
});

describe("the caller the tools see", () => {
  it("takes the user and company from the token and the role from the database, every time", async () => {
    const { claims } = await connect();
    const first = await resolveCaller(env.DB, claims);
    expect(first).toEqual({ ok: true, caller: { userId: claims.sub, orgId: claims[ORG_CLAIM], role: "admin" } });

    // Demote them: the same token now resolves to member, with no new sign-in.
    await env.DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ?1`).bind(claims.sub).run();
    const second = await resolveCaller(env.DB, claims);
    expect(second.ok && second.caller.role).toBe("member");
  });

  it("gives an unknown role the least access", async () => {
    const { claims } = await connect();
    await env.DB.prepare(`UPDATE "member" SET "role" = 'owner' WHERE "userId" = ?1`).bind(claims.sub).run();
    const lookup = await resolveCaller(env.DB, claims);
    expect(lookup.ok && lookup.caller.role).toBe("member");
  });

  it("refuses claims without a company", async () => {
    const { claims } = await connect();
    const { [ORG_CLAIM]: _dropped, ...withoutOrg } = claims;
    expect(await resolveCaller(env.DB, withoutOrg)).toEqual({ ok: false, reason: "token_missing_claims" });
  });
});

describe("CIMD fetcher host check", () => {
  it.each(["localhost", "app.localhost", "printer.local", "10.0.0.5", "127.0.0.1", "169.254.169.254", "172.20.1.1", "192.168.1.10", "[::1]", "[fd00::1]", "[::ffff:127.0.0.1]"])(
    "refuses %s",
    (host) => expect(isLocalOrPrivateHost(host)).toBe(true),
  );
  it.each(["chatgpt.com", "claude.ai", "8.8.8.8", "172.32.0.1"])("allows %s", (host) => expect(isLocalOrPrivateHost(host)).toBe(false));
});

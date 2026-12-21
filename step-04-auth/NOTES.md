# Step 04 notes

**Live MCP URL:** https://learn-mcp-step-04.sajidmehdi14.workers.dev/mcp

The step 03 notes server, now behind OAuth. Claude and ChatGPT sign the user in through Better Auth (with D1 as its database), every user gets a company (an organization in Better Auth), and every note belongs to one user in one company.

## What was built

- **Sign-in:** email and password (minimum 10 characters), on our own pages: `/sign-in`, `/sign-up`, `/select-company` and `/consent`. Every page is sent with a strict Content-Security-Policy (`script-src 'self'`, `frame-ancestors 'none'`, `form-action 'self'`).
- **OAuth 2.1 for MCP clients:** Better Auth's `mcp()` plugin is the authorization server. Access tokens are JWTs signed with our own key (`/api/auth/jwks`), issued for one audience, `…/mcp`, and carrying the chosen company in the claim `https://stockroom.example/org_id`.
- **Client registration:** Client ID Metadata Documents (CIMD) first, with the `mcp-2026-07-28` profile. Dynamic Client Registration (DCR) stays on only as a fallback, with the basic scopes.
- **Companies:** a new user's first session creates a personal company, with them as **admin**. A user in several companies chooses one on `/select-company`, and consent is stored per company.
- **The `/mcp` guard:** `requireMcpAuth` checks the signature, issuer, audience and expiry. Then `resolveCaller` reads the user's **current** membership and role from D1 on every request, so a removed user gets 403 on the next call and a demoted admin loses admin tools immediately. Tools receive only the verified caller and never take a user or company ID as input.
- **Per-user notes:** KV keys are `org:<orgId>:user:<userId>:note:<id>`, built only by `ownerPrefix()`, which refuses empty IDs and IDs containing `:`.
- **New tool:** `list_company_members` (read-only, admin only). A member gets a clear "Forbidden (403)" tool error telling the model not to retry.
- **Databases:** D1 `learn-mcp-step-04-auth` (sign-in data only, 15 tables from `migrations/0001_better_auth.sql`) and KV `learn-mcp-step-04-notes` (notes). Business data moves to Neon in step 5.

## How Claude and ChatGPT registered: CIMD, not DCR

I read the live `oauthClient` table after both clients connected (2026-12-21):

| Client | `clientId` | Method |
| --- | --- | --- |
| Claude (claude.ai) | `https://claude.ai/oauth/mcp-oauth-client-metadata` | **CIMD** |
| ChatGPT | `https://chatgpt.com/oauth/client.json` | **CIMD** |

Both use a URL as their client ID, so neither used the DCR fallback. ChatGPT's redirect URI is `https://chatgpt.com/connector_platform_oauth_redirect`. Locally, ChatGPT's metadata document returned 403 to the Worker (a bot check on their side); from the deployed Worker it loads normally.

## Client checks

| Check | Claude (claude.ai) | ChatGPT |
| --- | --- | --- |
| Adds the connector, opens our sign-in page, consent, connected | ✅ | ✅ (same account, signed in, not signed up) |
| Saves and lists the user's own notes | ✅ Karachi Foods note | ✅ |
| "Who is in my company?" (`list_company_members`, admin only) | ✅ one member, admin (`claude.png`) | ✅ one member, admin (`chatgpt.png`) |

Live database after connecting: 1 user, 1 company, 2 consents (one per client), 2 refresh tokens.

## Security review (prompt 8)

Tests are in `test/security.test.ts`. The suite has 80 tests across 5 files, all passing.

| Area | Result |
| --- | --- |
| Token validation | ✅ The ID token is refused at `/mcp` (same signing key, but its audience is the client). A wrong PKCE verifier is refused. A code can't be used twice. Refresh tokens rotate, and a used one is refused. Forged, opaque and wrong-audience tokens get 401. |
| Redirect URIs | ✅ An unregistered redirect URI, or one with `../`, goes to our own error page (`error=invalid_redirect`), never to the attacker. A token request with a different `redirect_uri` is refused. |
| Secret handling | ❌ → **fixed.** Better Auth only *warns* about a short secret, and refuses its public default secret only when `NODE_ENV=production`, which Workers don't set. So a missing secret would silently become a publicly known one. `assertStrongSecret()` now stops the Worker from starting with a missing, short (< 32 characters) or placeholder secret. The secret is set with a Cloudflare secret (deployed) and `.dev.vars` (local, git-ignored); only `.dev.vars.example` is committed. |
| CORS and CSRF | ✅ A cookie-authenticated request from another origin gets 403 (Better Auth's `trustedOrigins`; also checked live). `/mcp` allows any origin, but never with credentials, which is safe because it accepts only bearer tokens. Our pages can't be framed. |
| CIMD fetcher | ✅ 301, 302, 303, 307 and 308 are refused without being followed, 304 Not Modified is let through (the plugin revalidates its cache with `If-None-Match`, which is passed on), and plain http, credentials in the URL, private addresses and `169.254.169.254` are refused before any request is made. |

Redeployed after the fix as version `7049c3f1-0ebb-449a-8e18-238fe8549151`; the live checks still pass.

### Known gaps, left for later steps

- **CIMD and DNS rebinding.** Better Auth's Node transport resolves DNS once and pins the address. A Worker's `fetch()` can't do that, so a public hostname could resolve to a private address at fetch time. Mitigations: HTTPS only, no redirects, a private-host blocklist, Better Auth's own timeout and size limits, and Cloudflare's network not routing Workers' fetches to private address space.
- **Rate limiting.** Better Auth's default limiter keeps counters in memory, so each Worker instance counts separately. A shared limiter needs Durable Objects (step 11) or the hardening in step 16.
- **Open DCR.** Anyone can register a client. The consent page names the app as "the app's own claim" and shows the host the user goes back to, and registered clients get only the basic scopes. It can be switched off once every client uses CIMD.

## Notifications: one change from step 03

`delete_note` no longer sends `notifications/resources/updated` for `note://<id>`. `createMcpHandler`'s notifier broadcasts every event to every listener on the Worker instance, so that event would leak one user's note IDs to other users. It still sends `list_changed`, which carries no data. Per-user notifications need per-user state (Durable Objects, step 11).

## Optional prompt 9 (SSO)

Not done in this step.

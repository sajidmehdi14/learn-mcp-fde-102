import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import type { DBAdapter } from "better-auth/types";

// The Better Auth configuration, in one place. It imports nothing from Cloudflare, so the
// Worker (src/auth.ts) and the schema CLI (auth.cli.ts) build exactly the same config and
// the generated tables always match what the Worker uses.

export type AuthDeps = {
  /** D1 in the Worker; an in-memory SQLite database for the schema CLI. */
  database: BetterAuthOptions["database"];
  /** Signs session cookies and the OAuth flow's signed queries. A secret, never committed. */
  secret: string;
  /** The server's own origin, e.g. https://learn-mcp-step-04.<you>.workers.dev. */
  baseURL: string;
  fetchClientMetadataResource: ClientMetadataResourceFetch;
};

// The access-token claim that carries the company the user chose when they connected.
// Namespaced, as the OAuth spec advises for custom claims. Read by the /mcp guard (prompt 5).
export const ORG_CLAIM = "https://stockroom.example/org_id";

// Refuses a missing, short or placeholder BETTER_AUTH_SECRET. Better Auth only *warns* about
// a short secret, and only rejects its built-in default when NODE_ENV is "production", which
// a Worker doesn't set. Without this check a missing secret silently becomes a publicly known
// default, and anyone could forge session cookies. Failing at startup is safer.
const PLACEHOLDER_SECRETS = new Set([
  "replace-with-a-random-32-byte-secret", // .dev.vars.example
  "better-auth-secret-12345678901234567890", // Better Auth's built-in defaults
  "better-auth-secret-123456789",
]);

export function assertStrongSecret(secret: string | undefined): string {
  if (!secret || secret.length < 32 || PLACEHOLDER_SECRETS.has(secret)) {
    throw new Error(
      "BETTER_AUTH_SECRET is missing, shorter than 32 characters or a placeholder. Generate one with `openssl rand -base64 32` and set it in .dev.vars (local) or as a Worker secret (deployed).",
    );
  }
  return secret;
}

export function buildAuth({ database, secret, baseURL, fetchClientMetadataResource }: AuthDeps) {
  // The MCP endpoint is the "protected resource": tokens are issued for it (their audience),
  // and the server rejects tokens issued for anything else.
  const resource = `${baseURL}/mcp`;

  // The hooks below need Better Auth's database adapter, but they are part of the config
  // that creates it. This reference is filled in right after betterAuth() returns; hooks
  // only run later, during requests, so it is always set by then.
  let getAdapter: () => Promise<Pick<DBAdapter, "create" | "findMany" | "findOne">> = () => Promise.reject(new Error("Better Auth is not ready yet"));

  // The IDs of every company the user belongs to, read from the membership table.
  async function companyIdsOf(userId: string): Promise<string[]> {
    const rows = await (await getAdapter()).findMany<{ organizationId: string }>({
      model: "member",
      where: [{ field: "userId", value: userId }],
    });
    return rows.map((row) => row.organizationId);
  }

  // Creates a user's personal company, with them as its admin, and returns its ID.
  async function createPersonalCompany(userId: string): Promise<string> {
    const adapter = await getAdapter();
    const user = await adapter.findOne<{ name: string; email: string }>({ model: "user", where: [{ field: "id", value: userId }] });
    const company = await adapter.create<Record<string, unknown>, { id: string }>({
      model: "organization",
      data: { name: `${user?.name || user?.email || "My"}'s company`, slug: `personal-${userId.toLowerCase()}`, createdAt: new Date() },
    });
    await adapter.create({ model: "member", data: { organizationId: company.id, userId, role: "admin", createdAt: new Date() } });
    return company.id;
  }

  const auth = betterAuth({
    database,
    secret,
    baseURL,
    // Only our own pages may call the auth endpoints from a browser.
    trustedOrigins: [baseURL],

    // Sign in with an email and a password (the choice made in prompt 2). Better Auth hashes
    // passwords; we never see or store them in plain text.
    emailAndPassword: { enabled: true, minPasswordLength: 10 },

    // The JWT plugin's own /token route hands out session JWTs signed with the same key as
    // access tokens. MCP clients never need it, so it is switched off (Better Auth's advice).
    disabledPaths: ["/token"],

    databaseHooks: {
      session: {
        create: {
          // Every session starts with a company selected, because tools always work inside one.
          // On a user's very first sign-in (sign-up included) that is a new personal company,
          // with them as its admin; otherwise it is their first membership. The
          // select-company page (postLogin, below) lets users with several companies change it.
          // This runs here rather than in a user-created hook because Better Auth creates the
          // sign-up session before user hooks finish.
          before: async (session) => {
            const companyId = (await companyIdsOf(session.userId))[0] ?? (await createPersonalCompany(session.userId));
            return { data: { ...session, activeOrganizationId: companyId } };
          },
        },
      },
    },

    plugins: [
      // Signs access tokens as JWTs and publishes the public keys at /api/auth/jwks, so the
      // /mcp guard can verify a token without a database lookup. No set-auth-jwt header:
      // browsers don't need a JWT here.
      jwt({ disableSettingJwtHeader: true }),

      // Companies (tenants). Only two roles are used in this bootcamp: admin and member.
      // The creator of a company is its admin (Better Auth's default would be "owner").
      organization({ creatorRole: "admin" }),

      // The OAuth 2.1 authorization server for MCP clients, plus the protected-resource
      // metadata (RFC 9728) that tells Claude and ChatGPT where to sign in.
      // mcp() *is* the OAuth provider, so oauthProvider() is not added as well.
      mcp({
        resource,
        // Our own pages, served by the Worker (src/pages.ts).
        loginPage: "/sign-in",
        consentPage: "/consent",
        signup: { page: "/sign-up" },
        // After sign-in and before consent: choose which company to connect, when the user
        // has several, or when the session's company is not one they belong to.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ session, isContinuation }) => {
            const ids = await companyIdsOf(session.userId);
            if (!ids.includes(session.activeOrganizationId as string)) return true;
            return !isContinuation && ids.length > 1;
          },
          // Consent is stored per company, so connecting a second company asks again.
          consentReferenceId: ({ session }) => (session.activeOrganizationId as string | undefined) ?? undefined,
        },
        // Put the chosen company into the access token. Refuse to issue a token at all if the
        // user is no longer a member of it (for example, removed since they consented).
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId) throw new Error("No company was chosen for this connection");
          if (!(await companyIdsOf(user.id)).includes(referenceId)) {
            throw new Error("The user is no longer a member of the company they connected");
          }
          return { [ORG_CLAIM]: referenceId };
        },
        // Dynamic Client Registration, kept only as the fallback for clients that don't use
        // Client ID Metadata Documents yet. Anyone can register, so registered clients get
        // only the basic scopes, and native apps with localhost callbacks are accepted.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: ["openid", "profile", "email", "offline_access"],
        // Refresh tokens rotate, and an old one may not be reused even briefly
        // (Better Auth's advice for public clients with no secret).
        refreshTokenReuseInterval: 0,
      }),

      // Client ID Metadata Documents: a client's ID is an HTTPS URL to a JSON document that
      // describes it, so there is no registration step. "mcp-2026-07-28" pins the rules that
      // MCP's 2026-07-28 spec expects.
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });

  getAdapter = async () => (await auth.$context).adapter;
  return auth;
}

export type Auth = ReturnType<typeof buildAuth>;

import type { AuthInfo, McpRequestContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ORG_CLAIM } from "./auth-config.js";

// Who is calling: the one shape every tool, resource and prompt gets. It is built only from
// the verified access token and the membership table, never from tool arguments.
//   userId  the token's subject (sub)
//   orgId   the company the user chose when they connected (our org claim in the token)
//   role    their role in that company *right now*, read from the database on every request,
//           so removing or demoting someone takes effect on their next call, not when the
//           token expires
export const CallerSchema = z.object({
  userId: z.string().min(1),
  orgId: z.string().min(1),
  role: z.enum(["admin", "member"]),
});
export type Caller = z.infer<typeof CallerSchema>;

export type CallerLookup =
  | { ok: true; caller: Caller }
  | { ok: false; reason: "token_missing_claims" | "not_a_member" };

// Turns verified token claims into a Caller. `db` is the D1 sign-in database.
export async function resolveCaller(db: D1Database, claims: Record<string, unknown>): Promise<CallerLookup> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const orgId = typeof claims[ORG_CLAIM] === "string" ? (claims[ORG_CLAIM] as string) : "";
  if (!userId || !orgId) return { ok: false, reason: "token_missing_claims" };

  // Better Auth's membership table. One row per (company, user).
  const row = await db
    .prepare(`SELECT role FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2 LIMIT 1`)
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return { ok: false, reason: "not_a_member" };

  // Any role this server doesn't know (for example Better Auth's "owner") gets the least
  // access, not the most.
  const role = row.role === "admin" ? "admin" : "member";
  return { ok: true, caller: { userId, orgId, role } };
}

// The caller travels from the /mcp guard to the server factory inside the request's authInfo,
// which the MCP SDK passes through untouched.
export function toAuthInfo(token: string, claims: Record<string, unknown>, caller: Caller): AuthInfo {
  return {
    token,
    clientId: typeof claims.azp === "string" ? claims.azp : String(claims.client_id ?? ""),
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
    expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
    extra: { caller },
  };
}

// Reads the caller back out in the factory. Throws if it's missing, which can only happen if
// /mcp were ever routed around the guard: better a failed request than an anonymous one.
export function callerFrom(context: McpRequestContext | undefined): Caller {
  const parsed = CallerSchema.safeParse(context?.authInfo?.extra?.caller);
  if (!parsed.success) throw new Error("No verified caller on this request; /mcp must go through the auth guard");
  return parsed.data;
}

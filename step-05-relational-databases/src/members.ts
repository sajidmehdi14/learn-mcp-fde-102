import { env } from "cloudflare:workers";

// Reads a company's members from the sign-in database (Better Auth's member and user tables).
// The company ID always comes from the verified caller, never from a tool argument.

export type CompanyMember = { name: string; email: string; role: string; joinedAt: string };

// Keeps the answer small enough for a model's context.
export const MEMBER_LIST_LIMIT = 100;

export async function listCompanyMembers(orgId: string): Promise<{ members: CompanyMember[]; truncated: boolean }> {
  const { results } = await env.DB.prepare(
    `SELECT u."name" AS name, u."email" AS email, m."role" AS role, m."createdAt" AS joinedAt
       FROM "member" m JOIN "user" u ON u."id" = m."userId"
      WHERE m."organizationId" = ?1
      ORDER BY m."createdAt"
      LIMIT ?2`,
  )
    .bind(orgId, MEMBER_LIST_LIMIT + 1)
    .all<{ name: string; email: string; role: string; joinedAt: string | number }>();
  const members = results.slice(0, MEMBER_LIST_LIMIT).map((row) => ({
    ...row,
    // D1 returns Better Auth's dates as stored; normalise to ISO 8601 for the model.
    joinedAt: new Date(row.joinedAt).toISOString(),
  }));
  return { members, truncated: results.length > MEMBER_LIST_LIMIT };
}

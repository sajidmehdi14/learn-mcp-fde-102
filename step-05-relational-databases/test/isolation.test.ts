import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db.js";
import { callTool, connect, seededUser, signUp, type ToolResult } from "./helpers.js";

// Each company sees only its own sales, and only admins can list a company's members.
// Every check goes through /mcp with a real access token, as a client would.

type Rows = { rows: Record<string, string | number | null>[] };
const rows = (result: ToolResult) => (result.structuredContent as Rows).rows;
const revenue = async (token: string) =>
  Number(rows(await callTool(token, "answer_business_question", { question: "average_order_value", year: 2026 }))[0]!.revenue);

// Signs up a new user and moves them into `orgId` as a plain member (an admin inviting
// them, done straight in the database for the test). Returns their access token.
async function memberOf(orgId: string): Promise<string> {
  const user = await signUp();
  await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ?1`).bind(user.userId).run();
  await env.DB.prepare(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?1, ?2, ?3, 'member', ?4)`)
    .bind(crypto.randomUUID(), orgId, user.userId, Date.now())
    .run();
  return (await connect(user.email)).accessToken;
}

describe("sales data is per company", () => {
  it("a company with no data sees none of another company's sales, in any tool", async () => {
    await seededUser(); // some other company has data
    const empty = await connect();
    const answer = await callTool(empty.accessToken, "answer_business_question", { question: "top_products" });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("no sales data yet");
    const compared = await callTool(empty.accessToken, "compare_designs", { comparison: "customer_details" });
    expect(compared.isError).toBe(true);
    const schema = await callTool(empty.accessToken, "describe_schema");
    const counts = (schema.structuredContent as { tables: { rowsInYourCompany: number }[] }).tables.map((t) => t.rowsInYourCompany);
    expect(counts.every((n) => n === 0)).toBe(true);
  });

  it("a change in one company's data never shows up in another's answers", async () => {
    const a = await seededUser();
    const b = await seededUser();
    const before = await revenue(b.accessToken);
    // Add a big order to company A only, straight in the database.
    await withDb(env.DATABASE_URL, (db) =>
      db.query(`
        WITH o AS (
          INSERT INTO orders (org_id, order_ref, customer_id, order_date)
          SELECT $1, 'SO-ISO', customer_id, '2026-06-15' FROM customers WHERE org_id = $1 ORDER BY customer_id LIMIT 1
          RETURNING order_id)
        INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
        SELECT $1, o.order_id, p.product_id, 1000, 1000 FROM o, products p WHERE p.org_id = $1 ORDER BY p.product_id LIMIT 1`, [a.orgId]),
    );
    expect(await revenue(a.accessToken)).toBe(before + 1_000_000);
    expect(await revenue(b.accessToken)).toBe(before);
  });

  it("ignores a company ID smuggled into the arguments", async () => {
    await seededUser();
    const empty = await connect();
    // Zod drops keys a tool doesn't declare, and the company only ever comes from the token.
    const answer = await callTool(empty.accessToken, "answer_business_question", { question: "top_products", org_id: "org_demo", orgId: "org_demo" });
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("no sales data yet");
  });

  it("a member sees their company's sales (reading sales isn't admin-only)", async () => {
    const admin = await seededUser();
    const member = await memberOf(admin.orgId);
    expect(await revenue(member)).toBe(await revenue(admin.accessToken));
  });
});

describe("list_company_members is admin only", () => {
  it("lists the company's members for an admin", async () => {
    const admin = await connect();
    await memberOf(admin.claims["https://stockroom.example/org_id"] as string);
    const result = await callTool(admin.accessToken, "list_company_members");
    expect(result.isError).toBeFalsy();
    const members = result.structuredContent!.members as { email: string; role: string }[];
    expect(members.map((m) => m.role).sort()).toEqual(["admin", "member"]);
    expect(members.some((m) => m.email === admin.email)).toBe(true);
  });

  it("refuses a member with a 403-style error", async () => {
    const admin = await connect();
    const member = await memberOf(admin.claims["https://stockroom.example/org_id"] as string);
    const result = await callTool(member, "list_company_members");
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Forbidden (403)");
    expect(result.structuredContent).toBeUndefined();
  });

  it("refuses an admin on the very next call after they are demoted", async () => {
    const admin = await connect();
    expect((await callTool(admin.accessToken, "list_company_members")).isError).toBeFalsy();
    await env.DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ?1`).bind(admin.claims.sub).run();
    expect((await callTool(admin.accessToken, "list_company_members")).isError).toBe(true);
  });
});

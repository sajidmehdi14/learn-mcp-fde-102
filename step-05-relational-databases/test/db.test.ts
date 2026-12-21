import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db.js";

// The Worker's connection to Neon, from inside the Workers runtime, against the test branch
// (vitest.config.ts passes TEST_DATABASE_URL in as DATABASE_URL).

describe("the Neon connection", () => {
  it("connects through the pooler and runs a query", async () => {
    const answer = await withDb(env.DATABASE_URL, async (db) => (await db.query<{ n: number }>("SELECT 41 + 1 AS n")).rows[0]!.n);
    expect(answer).toBe(42);
  });

  it("sees the migrations the global setup applied", async () => {
    const exists = await withDb(env.DATABASE_URL, async (db) => {
      const { rows } = await db.query<{ t: string | null }>("SELECT to_regclass('public.schema_migrations')::text AS t");
      return rows[0]!.t;
    });
    expect(exists).toBe("schema_migrations");
  });

  it("refuses any write inside a read-only call", async () => {
    const attempt = withDb(env.DATABASE_URL, (db) => db.query("CREATE TABLE should_not_exist (id int)"), { readOnly: true });
    // 25006: read_only_sql_transaction
    await expect(attempt).rejects.toMatchObject({ code: "25006" });
  });

  it("reports a bad query as a normal error, without breaking the next call", async () => {
    await expect(withDb(env.DATABASE_URL, (db) => db.query("SELECT * FROM no_such_table"))).rejects.toMatchObject({ code: "42P01" });
    const ok = await withDb(env.DATABASE_URL, async (db) => (await db.query("SELECT 1 AS one")).rows[0]);
    expect(ok).toEqual({ one: 1 });
  });
});

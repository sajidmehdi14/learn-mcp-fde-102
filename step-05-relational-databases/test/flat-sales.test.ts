import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db.js";

// Migration 0001: the flat spreadsheet, on the freshly migrated test branch. These pin the data
// the later steps (normalization, compare_designs) rely on, and the anomalies it must show.
// Other tests seed copies into their own companies, so every query here names the demo company.

const one = <T>(sql: string) => withDb(env.DATABASE_URL, async (db) => (await db.query(sql)).rows[0] as T, { readOnly: true });

describe("staging.flat_sales", () => {
  it("holds a year of the demo company's order lines", async () => {
    const size = await one<{ rows: number; orders: number; first: string; last: string }>(`
      SELECT count(*)::int AS rows, count(DISTINCT order_ref)::int AS orders,
             min(order_date) AS first, max(order_date) AS last
      FROM staging.flat_sales WHERE org_id = 'org_demo'`);
    expect(size).toEqual({ rows: 726, orders: 366, first: "2026-01-01", last: "2026-12-30" });
  });

  it("has an update anomaly: one customer, two cities", async () => {
    const row = await one<{ cities: string[] }>(
      "SELECT array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities FROM staging.flat_sales WHERE org_id = 'org_demo' AND customer_name = 'Karachi Foods'",
    );
    expect(row.cities).toEqual(["Hyderabad", "Karachi"]);
  });

  it("has cells that hold several products (not 1NF)", async () => {
    const row = await one<{ n: number }>("SELECT count(*)::int AS n FROM staging.flat_sales WHERE org_id = 'org_demo' AND product_name LIKE '%,%'");
    expect(row.n).toBe(5);
  });

  it("keeps a customer and a product that live on one row only (the delete anomaly)", async () => {
    const row = await one<{ quetta: number; saffron: number }>(`
      SELECT count(*) FILTER (WHERE customer_name = 'Quetta Corner Store')::int AS quetta,
             count(*) FILTER (WHERE product_name = 'Saffron 1g')::int AS saffron
      FROM staging.flat_sales WHERE org_id = 'org_demo'`);
    expect(row).toEqual({ quetta: 1, saffron: 1 });
  });
});

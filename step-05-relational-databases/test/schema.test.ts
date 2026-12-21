import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { copyDemoCompany, DEMO_ORG } from "../db/seed.js";
import { withDb, type Db } from "../src/db.js";

// Migrations 0002 to 0004 on the freshly migrated test branch: the normalized design, its
// constraints, the company-in-every-key rule, and the seed that copies the demo company.

const db = <T>(fn: (db: Db) => Promise<T>) => withDb(env.DATABASE_URL, fn);
const one = <T>(sql: string, params: unknown[] = []) => db(async (c) => (await c.query(sql, params)).rows[0] as T);
const newOrg = () => `org_test_${crypto.randomUUID().replaceAll("-", "")}`;

// Runs a statement that must fail, inside a transaction that is always rolled back.
async function refused(sql: string, params: unknown[] = []) {
  return db(async (c) => {
    await c.query("BEGIN");
    try {
      await c.query(sql, params);
      return "accepted";
    } catch (error) {
      return (error as { code: string }).code;
    } finally {
      await c.query("ROLLBACK");
    }
  });
}

describe("normalization kept every line and every rupee", () => {
  it("splits the 5 multi-product cells into lines (1NF): 726 rows become 732 lines", async () => {
    expect(await one("SELECT (SELECT count(*) FROM staging.sales_1nf)::int AS lines")).toEqual({ lines: 732 });
  });

  it("ends with the same lines and revenue in order_items as in the 1NF table", async () => {
    const row = await one<{ lines: number; revenue: string; first: string }>(`
      SELECT count(*)::int AS lines, sum(quantity * unit_price)::text AS revenue,
             (SELECT sum(quantity * unit_price)::text FROM staging.sales_1nf WHERE org_id = $1) AS first
      FROM order_items WHERE org_id = $1`, [DEMO_ORG]);
    expect(row).toEqual({ lines: 732, revenue: "4778160.80", first: "4778160.80" });
  });

  it("has one row per customer, product and order", async () => {
    const row = await one(`
      SELECT (SELECT count(*) FROM customers WHERE org_id = $1)::int AS customers,
             (SELECT count(*) FROM products WHERE org_id = $1)::int AS products,
             (SELECT count(*) FROM categories WHERE org_id = $1)::int AS categories,
             (SELECT count(*) FROM orders WHERE org_id = $1)::int AS orders`, [DEMO_ORG]);
    expect(row).toEqual({ customers: 13, products: 15, categories: 6, orders: 366 });
  });
});

describe("each fact in one place (3NF)", () => {
  it("gives Karachi Foods one city (its latest) and Lahore Mart one email", async () => {
    const rows = await db(async (c) => (await c.query(
      "SELECT name, email, city FROM customers WHERE org_id = $1 AND name IN ('Karachi Foods', 'Lahore Mart') ORDER BY name", [DEMO_ORG])).rows);
    expect(rows).toEqual([
      { name: "Karachi Foods", email: "orders@karachifoods.example", city: "Hyderabad" },
      { name: "Lahore Mart", email: "purchasing@lahoremart.example", city: "Lahore" },
    ]);
  });

  it("files Green Tea under one category", async () => {
    const row = await one(`SELECT c.name AS category FROM products p JOIN categories c USING (org_id, category_id)
                           WHERE p.org_id = $1 AND p.name = 'Green Tea 100 bags'`, [DEMO_ORG]);
    expect(row).toEqual({ category: "Tea & Coffee" });
  });

  it("keeps the price charged on each line, even after the catalog price changed (the copy on purpose)", async () => {
    const row = await one(`
      SELECT p.list_price::text AS list, min(i.unit_price)::text AS lowest, max(i.unit_price)::text AS highest
      FROM order_items i JOIN products p USING (org_id, product_id)
      WHERE i.org_id = $1 AND p.name = 'Cooking Oil 1L' GROUP BY p.list_price`, [DEMO_ORG]);
    expect(row).toEqual({ list: "669.60", lowest: "620.00", highest: "669.60" });
  });

  it("can now cancel Quetta Corner Store's only order without forgetting the customer or the product", async () => {
    const after = await db(async (c) => {
      await c.query("BEGIN");
      try {
        await c.query("DELETE FROM orders WHERE org_id = $1 AND order_ref = 'SO-1366'", [DEMO_ORG]);
        return (await c.query(`
          SELECT (SELECT count(*) FROM customers WHERE org_id = $1 AND name = 'Quetta Corner Store')::int AS customer,
                 (SELECT count(*) FROM products  WHERE org_id = $1 AND name = 'Saffron 1g')::int AS product,
                 (SELECT count(*) FROM order_items i JOIN orders o USING (org_id, order_id) WHERE o.org_id = $1 AND o.order_ref = 'SO-1366')::int AS lines`,
          [DEMO_ORG])).rows[0];
      } finally {
        await c.query("ROLLBACK");
      }
    });
    expect(after).toEqual({ customer: 1, product: 1, lines: 0 });
  });
});

describe("constraints", () => {
  it("refuses a zero quantity and a negative price (CHECK)", async () => {
    expect(await refused("UPDATE order_items SET quantity = 0 WHERE org_id = $1", [DEMO_ORG])).toBe("23514");
    expect(await refused("UPDATE products SET list_price = -1 WHERE org_id = $1", [DEMO_ORG])).toBe("23514");
  });

  it("refuses a second customer with the same email in a company (UNIQUE)", async () => {
    expect(await refused(
      "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Copycat', 'orders@karachifoods.example', 'Karachi')", [DEMO_ORG],
    )).toBe("23505");
  });

  it("refuses an order for a customer that doesn't exist (FOREIGN KEY)", async () => {
    expect(await refused("INSERT INTO orders (org_id, order_ref, customer_id, order_date) VALUES ($1, 'SO-X', -1, '2026-01-01')", [DEMO_ORG])).toBe("23503");
  });

  it("refuses a missing value (NOT NULL)", async () => {
    expect(await refused("INSERT INTO customers (org_id, name, email) VALUES ($1, 'No City', 'nocity@example.com')", [DEMO_ORG])).toBe("23502");
  });
});

describe("the company is in every key", () => {
  it("refuses an order line that points at another company's product", async () => {
    const org = newOrg();
    const code = await db(async (c) => {
      await c.query("BEGIN");
      try {
        // A real order in a new company...
        await c.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Shop', 'shop@example.com', 'Karachi')", [org]);
        const order = await c.query(`INSERT INTO orders (org_id, order_ref, customer_id, order_date)
                                     SELECT $1, 'SO-1', customer_id, '2026-01-01' FROM customers WHERE org_id = $1 RETURNING order_id`, [org]);
        // ...whose line names the demo company's product ID. The foreign key is (org_id, product_id),
        // and that product doesn't exist in this company, so Postgres refuses it.
        const product = await c.query("SELECT product_id FROM products WHERE org_id = $1 LIMIT 1", [DEMO_ORG]);
        await c.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 1, 100)",
          [org, order.rows[0].order_id, product.rows[0].product_id]);
        return "accepted";
      } catch (error) {
        return (error as { code: string }).code;
      } finally {
        await c.query("ROLLBACK");
      }
    });
    expect(code).toBe("23503");
  });

  it("lets two companies use the same order numbers and emails", async () => {
    const org = newOrg();
    await db((c) => copyDemoCompany(c, org));
    const row = await one<{ companies: number }>(
      "SELECT count(DISTINCT org_id)::int AS companies FROM orders WHERE order_ref = 'SO-1001' AND org_id IN ($1, $2)", [DEMO_ORG, org]);
    expect(row.companies).toBe(2);
  });
});

describe("seeding a company from the demo", () => {
  it("copies everything into the company, with the same totals, and nothing on a second run", async () => {
    const org = newOrg();
    const first = await db((c) => copyDemoCompany(c, org));
    expect(first).toEqual({ categories: 6, products: 15, customers: 13, orders: 366, order_items: 732, flat_rows: 726 });
    const revenue = await one<{ revenue: string }>("SELECT sum(quantity * unit_price)::text AS revenue FROM order_items WHERE org_id = $1", [org]);
    expect(revenue.revenue).toBe("4778160.80");
    const second = await db((c) => copyDemoCompany(c, org));
    expect(second).toEqual({ categories: 0, products: 0, customers: 0, orders: 0, order_items: 0, flat_rows: 0 });
  });

  it("refuses to seed the demo company into itself", async () => {
    await expect(db((c) => copyDemoCompany(c, DEMO_ORG))).rejects.toThrow(/real company/);
  });
});

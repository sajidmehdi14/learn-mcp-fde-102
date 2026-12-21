import type pg from "pg";

// Copies the demo company's sales ("org_demo", loaded by the migrations) into another company, so
// a signed-in user's own company has data to ask about. Used by scripts/seed.ts and by the tests.
//
// Safe to run twice: every insert skips rows the company already has (ON CONFLICT DO NOTHING on
// the natural keys: category name, product name, customer email, order number).
// The IDs are new in the target company; rows are matched by those natural keys, never by ID,
// and every row written carries the target org_id, so nothing can point back at org_demo.

export const DEMO_ORG = "org_demo";

export type SeedResult = { categories: number; products: number; customers: number; orders: number; order_items: number; flat_rows: number };

export async function copyDemoCompany(db: pg.Client, orgId: string): Promise<SeedResult> {
  if (!orgId || orgId === DEMO_ORG) throw new Error("Give the ID of a real company, not the demo company.");
  const run = async (sql: string) => (await db.query(sql, [orgId, DEMO_ORG])).rowCount ?? 0;

  await db.query("BEGIN");
  try {
    const result: SeedResult = {
      categories: await run(`
        INSERT INTO categories (org_id, name)
        SELECT $1, name FROM categories WHERE org_id = $2
        ON CONFLICT (org_id, name) DO NOTHING`),
      products: await run(`
        INSERT INTO products (org_id, category_id, name, list_price)
        SELECT $1, tc.category_id, p.name, p.list_price
        FROM products p
        JOIN categories c  ON c.org_id = p.org_id AND c.category_id = p.category_id
        JOIN categories tc ON tc.org_id = $1 AND tc.name = c.name
        WHERE p.org_id = $2
        ON CONFLICT (org_id, name) DO NOTHING`),
      customers: await run(`
        INSERT INTO customers (org_id, name, email, city)
        SELECT $1, name, email, city FROM customers WHERE org_id = $2
        ON CONFLICT DO NOTHING`),
      orders: await run(`
        INSERT INTO orders (org_id, order_ref, customer_id, order_date)
        SELECT $1, o.order_ref, tc.customer_id, o.order_date
        FROM orders o
        JOIN customers c  ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        JOIN customers tc ON tc.org_id = $1 AND tc.email = c.email
        WHERE o.org_id = $2
        ON CONFLICT (org_id, order_ref) DO NOTHING`),
      order_items: await run(`
        INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
        SELECT $1, t_o.order_id, t_p.product_id, i.quantity, i.unit_price
        FROM order_items i
        JOIN orders o     ON o.org_id = i.org_id AND o.order_id = i.order_id
        JOIN products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
        JOIN orders t_o   ON t_o.org_id = $1 AND t_o.order_ref = o.order_ref
        JOIN products t_p ON t_p.org_id = $1 AND t_p.name = p.name
        WHERE i.org_id = $2
        ON CONFLICT DO NOTHING`),
      // The raw spreadsheet too, so compare_designs can show this company the same anomalies.
      // It has no key to conflict on, so it is copied only if the company has none yet.
      flat_rows: await run(`
        INSERT INTO staging.flat_sales
          (org_id, sheet_row, order_ref, order_date, customer_name, customer_email, customer_city,
           product_name, category, unit_price, quantity)
        SELECT $1, sheet_row, order_ref, order_date, customer_name, customer_email, customer_city,
               product_name, category, unit_price, quantity
        FROM staging.flat_sales
        WHERE org_id = $2 AND NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1)`),
    };
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

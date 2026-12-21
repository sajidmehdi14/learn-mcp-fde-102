import { env } from "cloudflare:workers";
import { withDb, type Db } from "./db.js";

// Every query the sales tools can run. The model never writes SQL: it picks a question by name,
// and the code runs that question's fixed, reviewed SQL with parameters. $1 is always the
// caller's company (from the verified token), so every query only ever sees that company's rows.
// Everything runs in a READ ONLY transaction, so even a bug here can't change data.

export type Row = Record<string, string | number | null>;

function readOnly<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  return withDb(env.DATABASE_URL, fn, { readOnly: true });
}

// ---------------------------------------------------------------- the ten business questions

type Param = "year" | "limit";
type Question = { title: string; about: string; params: Param[]; sql: string };

// Parameters are numbered in the order each question lists them, after $1 (the company):
// a question with params ["year", "limit"] gets $2 = year and $3 = limit; ["limit"] gets $2 = limit.
// $2 is the year when a question uses it: the one asked for, or else the latest year this
// company has orders in. Money is rounded to 2 decimals and returned as a number of PKR.
const YEAR = `coalesce($2::int, (SELECT max(extract(year FROM order_date))::int FROM orders WHERE org_id = $1))`;
const LINE_TOTAL = `(i.quantity * i.unit_price)`;

export const QUESTIONS = {
  monthly_revenue: {
    title: "Revenue by month",
    about: "revenue and number of orders for each month of a year",
    params: ["year"],
    sql: `
      SELECT to_char(o.order_date, 'YYYY-MM') AS month, count(DISTINCT o.order_id)::int AS orders,
             round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
      FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE o.org_id = $1 AND extract(year FROM o.order_date) = ${YEAR}
      GROUP BY 1 ORDER BY 1`,
  },
  quarterly_revenue: {
    title: "Revenue by quarter",
    about: "revenue for each quarter of a year, with the change from the previous quarter",
    params: ["year"],
    sql: `
      WITH q AS (
        SELECT extract(quarter FROM o.order_date)::int AS quarter, sum(${LINE_TOTAL}) AS revenue
        FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
        WHERE o.org_id = $1 AND extract(year FROM o.order_date) = ${YEAR}
        GROUP BY 1)
      SELECT 'Q' || quarter AS quarter, round(revenue, 2)::float8 AS revenue,
             round(100 * (revenue / lag(revenue) OVER (ORDER BY quarter) - 1), 1)::float8 AS change_percent
      FROM q ORDER BY q.quarter`,
  },
  top_products: {
    title: "Top products",
    about: "the products that brought in the most revenue in a year",
    params: ["year", "limit"],
    sql: `
      SELECT p.name AS product, c.name AS category, sum(i.quantity)::int AS units_sold,
             round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
      FROM order_items i
      JOIN orders o     ON o.org_id = i.org_id AND o.order_id = i.order_id
      JOIN products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE i.org_id = $1 AND extract(year FROM o.order_date) = ${YEAR}
      GROUP BY p.name, c.name ORDER BY revenue DESC, product LIMIT $3`,
  },
  best_customers: {
    title: "Best customers",
    about: "the customers who spent the most in a year",
    params: ["year", "limit"],
    sql: `
      SELECT cu.name AS customer, cu.city, count(DISTINCT o.order_id)::int AS orders,
             round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
      FROM orders o
      JOIN customers cu  ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE o.org_id = $1 AND extract(year FROM o.order_date) = ${YEAR}
      GROUP BY cu.name, cu.city ORDER BY revenue DESC, customer LIMIT $3`,
  },
  revenue_by_category: {
    title: "Revenue by category",
    about: "revenue and share of the total for each product category in a year",
    params: ["year"],
    sql: `
      SELECT c.name AS category, round(sum(${LINE_TOTAL}), 2)::float8 AS revenue,
             round(100 * sum(${LINE_TOTAL}) / sum(sum(${LINE_TOTAL})) OVER (), 1)::float8 AS share_percent
      FROM order_items i
      JOIN orders o     ON o.org_id = i.org_id AND o.order_id = i.order_id
      JOIN products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE i.org_id = $1 AND extract(year FROM o.order_date) = ${YEAR}
      GROUP BY c.name ORDER BY revenue DESC`,
  },
  revenue_by_city: {
    title: "Revenue by city",
    about: "revenue and number of customers for each city, using each customer's current city",
    params: ["year"],
    sql: `
      SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers,
             round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
      FROM orders o
      JOIN customers cu  ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE o.org_id = $1 AND extract(year FROM o.order_date) = ${YEAR}
      GROUP BY cu.city ORDER BY revenue DESC, cu.city`,
  },
  average_order_value: {
    title: "Average order value",
    about: "number of orders, total revenue and the average value of an order in a year",
    params: ["year"],
    sql: `
      SELECT count(*)::int AS orders, round(sum(total), 2)::float8 AS revenue,
             round(avg(total), 2)::float8 AS average_order_value,
             round(max(total), 2)::float8 AS largest_order
      FROM (SELECT o.order_id, sum(${LINE_TOTAL}) AS total
            FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
            WHERE o.org_id = $1 AND extract(year FROM o.order_date) = ${YEAR}
            GROUP BY o.order_id) AS per_order
      HAVING count(*) > 0`,
  },
  orders_by_weekday: {
    title: "Orders by weekday",
    about: "how many orders arrive on each day of the week, and their revenue, in a year",
    params: ["year"],
    sql: `
      SELECT to_char(o.order_date, 'FMDay') AS weekday, count(DISTINCT o.order_id)::int AS orders,
             round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
      FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE o.org_id = $1 AND extract(year FROM o.order_date) = ${YEAR}
      GROUP BY extract(isodow FROM o.order_date), 1 ORDER BY extract(isodow FROM o.order_date)`,
  },
  lapsed_customers: {
    title: "Lapsed customers",
    about: "customers with no order in the 60 days before this company's latest order, most recent first",
    params: ["limit"],
    sql: `
      WITH last AS (SELECT max(order_date) AS day FROM orders WHERE org_id = $1)
      SELECT cu.name AS customer, cu.email, cu.city, max(o.order_date)::text AS last_order,
             ((SELECT day FROM last) - max(o.order_date))::int AS days_since
      FROM customers cu JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
      WHERE cu.org_id = $1
      GROUP BY cu.name, cu.email, cu.city
      HAVING max(o.order_date) < (SELECT day FROM last) - 60
      ORDER BY last_order DESC LIMIT $2`,
  },
  price_changes: {
    title: "Price changes",
    about: "products whose price changed during a year, with the lowest and highest price charged and today's catalog price",
    params: ["year"],
    sql: `
      SELECT p.name AS product, min(i.unit_price)::float8 AS lowest_price, max(i.unit_price)::float8 AS highest_price,
             p.list_price::float8 AS catalog_price,
             min(o.order_date) FILTER (WHERE i.unit_price = p.list_price)::text AS current_price_since
      FROM order_items i
      JOIN orders o   ON o.org_id = i.org_id AND o.order_id = i.order_id
      JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
      WHERE i.org_id = $1 AND extract(year FROM o.order_date) = ${YEAR}
      GROUP BY p.name, p.list_price HAVING min(i.unit_price) <> max(i.unit_price)
      ORDER BY product`,
  },
} satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export async function answerQuestion(orgId: string, name: QuestionName, options: { year?: number; limit: number }) {
  const question: Question = QUESTIONS[name];
  // Postgres refuses a parameter the SQL never uses, so each question gets only its own.
  const values: unknown[] = [orgId, ...question.params.map((param) => (param === "year" ? (options.year ?? null) : options.limit))];
  return readOnly(async (db) => {
    const { rows } = await db.query<Row>(question.sql, values);
    const { rows: about } = await db.query<{ year: number | null; has_data: boolean }>(
      `SELECT ${YEAR} AS year, EXISTS (SELECT 1 FROM orders WHERE org_id = $1) AS has_data`, [orgId, options.year ?? null]);
    return { rows, year: question.params.includes("year") ? about[0]!.year : null, hasData: about[0]!.has_data };
  });
}

// ---------------------------------------------------------------- describe_schema

// The tables the tools read, with a sentence each for the model. Fixed: the tool never takes a
// table name, so it can't be pointed at the sign-in data or Postgres' own tables.
export const TABLES = {
  customers: "The businesses that buy from the company: one row each, with their current email and city.",
  categories: "Product groups, such as Rice & Grains or Tea & Coffee.",
  products: "The catalog: each product's name, category and today's list price.",
  orders: "One row per order: its order number, customer and date.",
  order_items: "One row per product on an order: quantity and the price actually charged (kept on purpose, so old orders keep their price when the catalog changes).",
  "staging.flat_sales": "The original spreadsheet, kept for comparison: one row per order line with customer and product details repeated on every row. Not used for answers.",
} as const;
const TABLE_NAMES = Object.keys(TABLES);

export async function describeSchema(orgId: string) {
  return readOnly(async (db) => {
    const { rows: columns } = await db.query<{ table: string; name: string; type: string; nullable: boolean }>(`
      SELECT CASE WHEN table_schema = 'public' THEN table_name ELSE table_schema || '.' || table_name END AS table,
             column_name AS name, data_type AS type, is_nullable = 'YES' AS nullable
      FROM information_schema.columns
      WHERE (CASE WHEN table_schema = 'public' THEN table_name ELSE table_schema || '.' || table_name END) = ANY($1)
      ORDER BY table_schema, table_name, ordinal_position`, [TABLE_NAMES]);
    // Keys from Postgres' catalog: p = primary key, f = foreign key, u = unique.
    const { rows: keys } = await db.query<{ table: string; kind: "p" | "f" | "u"; columns: string[]; ref_table: string | null; ref_columns: string[] }>(`
      SELECT c.conrelid::regclass::text AS table, c.contype AS kind,
             array(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY AS k(num, pos)
                   JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num ORDER BY k.pos) AS columns,
             c.confrelid::regclass::text AS ref_table,
             array(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY AS k(num, pos)
                   JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.num ORDER BY k.pos) AS ref_columns
      FROM pg_constraint c
      WHERE c.conrelid = ANY($1::regclass[]) AND c.contype IN ('p', 'f', 'u')
      ORDER BY c.conname`, [TABLE_NAMES]);
    const { rows: counts } = await db.query<Record<string, number>>(`
      SELECT ${TABLE_NAMES.map((t) => `(SELECT count(*) FROM ${t} WHERE org_id = $1)::int AS "${t}"`).join(", ")}`, [orgId]);

    return TABLE_NAMES.map((table) => {
      const own = keys.filter((k) => k.table === table);
      return {
        table,
        about: TABLES[table as keyof typeof TABLES],
        rowsInYourCompany: counts[0]![table] ?? 0,
        columns: columns.filter((c) => c.table === table).map(({ name, type, nullable }) => ({ name, type, nullable })),
        primaryKey: own.find((k) => k.kind === "p")?.columns ?? [],
        foreignKeys: own.filter((k) => k.kind === "f").map((k) => ({ columns: k.columns, references: { table: k.ref_table!, columns: k.ref_columns } })),
        unique: own.filter((k) => k.kind === "u").map((k) => k.columns),
      };
    });
  });
}

// ---------------------------------------------------------------- compare_designs

export const COMPARISONS = {
  customer_details: "each customer's city and email",
  product_categories: "each product's category",
  revenue_by_category: "revenue per category",
} as const;
export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

export type Comparison = { flat: Row[]; normalized: Row[]; differences: string[] };

export async function compareDesigns(orgId: string, name: ComparisonName): Promise<Comparison> {
  return readOnly(async (db) => {
    const q = async (sql: string) => (await db.query<Row>(sql, [orgId])).rows;
    if (name === "customer_details") {
      const flat = await q(`
        SELECT customer_name AS customer, string_agg(DISTINCT customer_city, ' | ') AS cities,
               string_agg(DISTINCT customer_email, ' | ') AS emails, count(*)::int AS rows
        FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_name ORDER BY customer_name`);
      const normalized = await q(`SELECT name AS customer, city, email FROM customers WHERE org_id = $1 ORDER BY name`);
      const differences = flat
        .filter((r) => String(r.cities).includes("|") || String(r.emails).includes("|"))
        .map((r) => {
          const now = normalized.find((n) => n.customer === r.customer);
          return `${r.customer}: the spreadsheet has ${String(r.cities).includes("|") ? `cities ${r.cities}` : `emails ${r.emails}`} across ${r.rows} rows (an update anomaly: the change was typed on some rows only). The normalized customers table has one row: ${now?.city}, ${now?.email}.`;
        });
      return { flat, normalized, differences };
    }
    if (name === "product_categories") {
      const flat = await q(`
        SELECT product_name AS product, string_agg(DISTINCT category, ' | ') AS categories, count(*)::int AS rows
        FROM staging.flat_sales WHERE org_id = $1 GROUP BY product_name ORDER BY product_name`);
      const normalized = await q(`
        SELECT p.name AS product, c.name AS category FROM products p
        JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
        WHERE p.org_id = $1 ORDER BY p.name`);
      const differences = [
        ...flat.filter((r) => String(r.product).includes(",")).map((r) =>
          `"${r.product}" is one spreadsheet cell holding several products (not first normal form). The normalized design stores each as its own order line.`),
        ...flat.filter((r) => !String(r.product).includes(",") && String(r.categories).includes("|")).map((r) =>
          `${r.product} is filed under ${r.categories} in the spreadsheet (an update anomaly). The normalized products table has one category: ${normalized.find((n) => n.product === r.product)?.category}.`),
      ];
      return { flat, normalized, differences };
    }
    // revenue_by_category: a cell with several products can't be multiplied out, so the flat
    // query has to skip those rows; and a product filed under two categories splits its revenue.
    const flat = await q(`
      SELECT category, round(sum(quantity::numeric * unit_price::numeric), 2)::float8 AS revenue
      FROM staging.flat_sales WHERE org_id = $1 AND quantity NOT LIKE '%,%'
      GROUP BY category ORDER BY revenue DESC`);
    const skipped = (await q(`SELECT count(*)::int AS n FROM staging.flat_sales WHERE org_id = $1 AND quantity LIKE '%,%'`))[0]!.n;
    const normalized = await q(`
      SELECT c.name AS category, round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
      FROM order_items i
      JOIN products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE i.org_id = $1 GROUP BY c.name ORDER BY revenue DESC`);
    const differences = normalized
      .map((n) => ({ category: n.category, flat: Number(flat.find((f) => f.category === n.category)?.revenue ?? 0), normalized: Number(n.revenue) }))
      .filter((d) => Math.abs(d.flat - d.normalized) >= 0.01)
      .map((d) => `${d.category}: spreadsheet ${d.flat.toFixed(2)}, normalized ${d.normalized.toFixed(2)} (difference ${(d.normalized - d.flat).toFixed(2)}).`);
    if (Number(skipped) > 0) differences.push(`${skipped} spreadsheet rows were left out of the spreadsheet totals because one cell held several products and quantities.`);
    return { flat, normalized, differences };
  });
}

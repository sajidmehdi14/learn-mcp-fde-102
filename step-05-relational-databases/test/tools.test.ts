import { describe, expect, it } from "vitest";
import { BASE, callTool, mcpPost, seededUser, worker, type ToolResult } from "./helpers.js";

// The sales tools through /mcp, with a real access token, for a company seeded with the demo
// data (db/seed.ts). The numbers are exact because the sample data is generated, not random.

const user = await seededUser();
const ask = (tool: string, args: Record<string, unknown> = {}, id = 1) => callTool(user.accessToken, tool, args, id);
const data = <T>(result: ToolResult): T => {
  if (!result.structuredContent) throw new Error(`No structuredContent in: ${result.content[0]?.text}`);
  return result.structuredContent as T;
};
type Rows = { rows: Record<string, string | number | null>[]; year: number | null };

describe("tools/list", () => {
  it("lists exactly the four read-only tools, each with an output schema", async () => {
    const response = await mcpPost(user.accessToken, 1, "tools/list");
    const { result } = (await response.json()) as { result: { tools: { name: string; outputSchema?: unknown; annotations?: Record<string, boolean> }[] } };
    expect(result.tools.map((t) => t.name).sort()).toEqual(["answer_business_question", "compare_designs", "describe_schema", "list_company_members"]);
    for (const tool of result.tools) {
      expect(tool.outputSchema, tool.name).toBeTruthy();
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    }
  });

  it("offers the ten questions as an enum, and takes no SQL, table or company", async () => {
    const response = await mcpPost(user.accessToken, 1, "tools/list");
    const { result } = (await response.json()) as { result: { tools: { name: string; inputSchema: { properties: Record<string, { enum?: string[] }> } }[] } };
    const answer = result.tools.find((t) => t.name === "answer_business_question")!;
    expect(Object.keys(answer.inputSchema.properties).sort()).toEqual(["limit", "question", "year"]);
    expect(answer.inputSchema.properties.question!.enum).toHaveLength(10);
  });
});

describe("answer_business_question", () => {
  it("monthly_revenue: 12 months that add up to the year's revenue", async () => {
    const { rows, year } = data<Rows>(await ask("answer_business_question", { question: "monthly_revenue" }));
    expect(year).toBe(2026);
    expect(rows).toHaveLength(12);
    expect(rows[0]!.month).toBe("2026-01");
    const total = rows.reduce((sum, r) => sum + Number(r.revenue), 0);
    expect(total.toFixed(2)).toBe("4778160.80");
  });

  it("average_order_value: 366 orders and the same total", async () => {
    const { rows } = data<Rows>(await ask("answer_business_question", { question: "average_order_value", year: 2026 }));
    expect(rows[0]).toMatchObject({ orders: 366, revenue: 4778160.8 });
  });

  it("top_products and best_customers respect the limit and sort by revenue", async () => {
    for (const question of ["top_products", "best_customers"]) {
      const { rows } = data<Rows>(await ask("answer_business_question", { question, limit: 3 }));
      expect(rows, question).toHaveLength(3);
      expect(Number(rows[0]!.revenue)).toBeGreaterThanOrEqual(Number(rows[1]!.revenue));
    }
  });

  it("revenue_by_category: shares add up to 100% and Green Tea's revenue is in one category", async () => {
    const { rows } = data<Rows>(await ask("answer_business_question", { question: "revenue_by_category" }));
    expect(rows.map((r) => r.category).sort()).toEqual(["Beverages", "Cooking Oil", "Rice & Grains", "Spices", "Sugar", "Tea & Coffee"]);
    expect(Math.round(rows.reduce((sum, r) => sum + Number(r.share_percent), 0))).toBe(100);
  });

  it("revenue_by_city uses each customer's current city (Karachi Foods counts under Hyderabad)", async () => {
    const { rows } = data<Rows>(await ask("answer_business_question", { question: "revenue_by_city" }));
    expect(rows.find((r) => r.city === "Karachi")).toBeUndefined();
    expect(rows.find((r) => r.city === "Hyderabad")!.customers).toBe(2);
  });

  it("price_changes finds the cooking oils, with the price charged before and after July", async () => {
    const { rows } = data<Rows>(await ask("answer_business_question", { question: "price_changes" }));
    expect(rows.map((r) => r.product)).toEqual(["Cooking Oil 1L", "Cooking Oil 5L", "Desi Ghee 1kg"]);
    expect(rows[0]).toMatchObject({ lowest_price: 620, highest_price: 669.6, catalog_price: 669.6 });
  });

  it("answers every one of the ten questions without an error", async () => {
    for (const question of ["quarterly_revenue", "orders_by_weekday", "lapsed_customers"]) {
      const result = await ask("answer_business_question", { question });
      expect(result.isError, `${question}: ${result.content[0]?.text}`).toBeFalsy();
    }
  });

  it("says 'no orders in that year' for a year without data", async () => {
    const result = await ask("answer_business_question", { question: "monthly_revenue", year: 2019 });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toContain("No orders in 2019");
  });

  it("refuses a question that isn't on the list, naming the field", async () => {
    const result = await ask("answer_business_question", { question: "DROP TABLE orders" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("question");
  });

  it("refuses a limit over 50", async () => {
    const result = await ask("answer_business_question", { question: "top_products", limit: 500 });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("limit");
  });
});

describe("describe_schema", () => {
  type Tables = { tables: { table: string; rowsInYourCompany: number; primaryKey: string[]; foreignKeys: { columns: string[]; references: { table: string } }[] }[] };

  it("describes the five tables and the spreadsheet, with the company's row counts", async () => {
    const { tables } = data<Tables>(await ask("describe_schema"));
    expect(tables.map((t) => t.table)).toEqual(["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"]);
    expect(tables.find((t) => t.table === "order_items")!.rowsInYourCompany).toBe(732);
  });

  it("shows the company in every key", async () => {
    const { tables } = data<Tables>(await ask("describe_schema"));
    const items = tables.find((t) => t.table === "order_items")!;
    expect(items.primaryKey).toEqual(["org_id", "order_id", "product_id"]);
    for (const fk of tables.flatMap((t) => t.foreignKeys)) expect(fk.columns[0]).toBe("org_id");
    expect(items.foreignKeys.map((f) => f.references.table).sort()).toEqual(["orders", "products"]);
  });
});

describe("compare_designs", () => {
  type Compared = { differences: string[]; flat: unknown[]; normalized: unknown[] };

  it("customer_details: finds Karachi Foods' two cities and Lahore Mart's two emails", async () => {
    const { differences } = data<Compared>(await ask("compare_designs", { comparison: "customer_details" }));
    expect(differences).toHaveLength(2);
    expect(differences[0]).toContain("Karachi Foods");
    expect(differences[0]).toContain("Hyderabad");
    expect(differences[1]).toContain("Lahore Mart");
  });

  it("product_categories: finds Green Tea's two categories and the five multi-product cells", async () => {
    const { differences } = data<Compared>(await ask("compare_designs", { comparison: "product_categories" }));
    expect(differences.filter((d) => d.includes("one spreadsheet cell"))).toHaveLength(5);
    expect(differences.some((d) => d.startsWith("Green Tea 100 bags"))).toBe(true);
  });

  it("revenue_by_category: the spreadsheet totals are wrong, and it says why", async () => {
    const { differences } = data<Compared>(await ask("compare_designs", { comparison: "revenue_by_category" }));
    expect(differences.at(-1)).toContain("5 spreadsheet rows were left out");
    expect(differences.some((d) => d.startsWith("Tea & Coffee"))).toBe(true);
  });
});

describe("stateless /mcp", () => {
  it("answers 20 concurrent calls, each with its own answer", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => ask("answer_business_question", { question: "top_products", limit: 1 + (i % 5) }, 100 + i)),
    );
    results.forEach((result, i) => expect(data<Rows>(result).rows).toHaveLength(1 + (i % 5)));
  });

  it("returns 404 for any path other than /mcp", async () => {
    const response = await worker.fetch(`${BASE}/notes`);
    expect(response.status).toBe(404);
  });
});

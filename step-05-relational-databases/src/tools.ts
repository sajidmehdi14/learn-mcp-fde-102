import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "./caller.js";
import { listCompanyMembers, MEMBER_LIST_LIMIT } from "./members.js";
import {
  answerQuestion,
  COMPARISON_NAMES,
  COMPARISONS,
  compareDesigns,
  describeSchema,
  QUESTION_NAMES,
  QUESTIONS,
  type Row,
} from "./sales.js";

// The tools the model can call. All of them only read, and all of them work inside the caller's
// company, which comes from the verified token (src/caller.ts). None takes a company, a table
// name or SQL as input: the model picks from fixed questions, and the code runs fixed SQL.

// ------------------------------------------------------------------------------ schemas

// Values a cell can hold in a result row: text, a number (money is a number of PKR) or empty.
const RowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));

const DescribeSchemaInput = z.object({});
const DescribeSchemaOutput = z.object({
  tables: z.array(
    z.object({
      table: z.string(),
      about: z.string().describe("What the table holds, in one sentence."),
      rowsInYourCompany: z.number().int(),
      columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
      primaryKey: z.array(z.string()).describe("The columns that identify one row. Every key starts with org_id, the company."),
      foreignKeys: z.array(z.object({ columns: z.array(z.string()), references: z.object({ table: z.string(), columns: z.array(z.string()) }) })),
      unique: z.array(z.array(z.string())).describe("Column sets that can't repeat within a company."),
    }),
  ),
});

const questionList = QUESTION_NAMES.map((name) => `${name} (${QUESTIONS[name].about})`).join("; ");
const AnswerInput = z.object({
  question: z.enum(QUESTION_NAMES).describe(`Which question to answer: ${questionList}.`),
  year: z
    .number()
    .int()
    .min(2000)
    .max(2100)
    .optional()
    .describe("The calendar year to look at, for example 2026. Leave it out to use the latest year the company has orders in. Ignored by lapsed_customers."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("How many rows to return for top_products, best_customers and lapsed_customers, from 1 to 50. Defaults to 10. Ignored by the others."),
});
const AnswerOutput = z.object({
  question: z.enum(QUESTION_NAMES),
  title: z.string(),
  year: z.number().int().nullable().describe("The year the answer covers, or null for questions that don't use a year."),
  currency: z.literal("PKR"),
  rows: z.array(RowSchema),
});

const CompareInput = z.object({
  comparison: z
    .enum(COMPARISON_NAMES)
    .describe(`What to compare: ${COMPARISON_NAMES.map((n) => `${n} (${COMPARISONS[n]})`).join("; ")}.`),
});
const CompareOutput = z.object({
  comparison: z.enum(COMPARISON_NAMES),
  flat: z.array(RowSchema).describe("The answer from the original spreadsheet (staging.flat_sales)."),
  normalized: z.array(RowSchema).describe("The answer from the normalized tables."),
  differences: z.array(z.string()).describe("Each difference, and the anomaly that caused it."),
});

const ListCompanyMembersInput = z.object({});
const ListCompanyMembersOutput = z.object({
  members: z.array(
    z.object({
      name: z.string(),
      email: z.string(),
      role: z.string().describe("admin or member."),
      joinedAt: z.string().describe("When they joined the company, in ISO 8601 (UTC)."),
    }),
  ),
  truncated: z.boolean().describe(`true if the company has more than ${MEMBER_LIST_LIMIT} members and only the first ${MEMBER_LIST_LIMIT} are shown.`),
});

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

// ------------------------------------------------------------------------------ helpers

// A recoverable error: isError tells the model the call failed, and the text tells it
// what to do next, so a failure becomes a next step instead of a dead end.
function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

// Turns a database failure into a recoverable error. The details go to the Worker's logs; the
// model gets a short message without internal details (no SQL, no hostnames).
async function guarded<T>(action: string, work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    console.error(JSON.stringify({ event: "sales_db_error", action, error: String(error) }));
    return toolError(`Couldn't ${action} because the sales database didn't answer. Nothing was changed. Try again in a moment.`);
  }
}

// A few rows as plain text for the model and for clients that don't read structuredContent.
function rowsAsText(rows: Row[], max = 20): string {
  const lines = rows.slice(0, max).map((row) => "- " + Object.entries(row).map(([k, v]) => `${k}: ${v ?? "none"}`).join(", "));
  if (rows.length > max) lines.push(`…and ${rows.length - max} more rows in structuredContent.`);
  return lines.join("\n");
}

const NO_DATA =
  "Your company has no sales data yet. The data is loaded per company: ask the person who set up this server to seed it for your company.";

// ------------------------------------------------------------------------------ tools

// Registers every tool on a fresh server. Called once per request by the factory in index.ts.
export function registerTools(server: McpServer, caller: Caller): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describes the company's sales database: each table, what it holds, its columns, primary key, foreign keys and unique columns, " +
        "and how many rows the user's company has in it. Use it when the user asks how the data is organized, what a table or column means, " +
        "how tables relate, or why the design is normalized. It returns no sales figures; use answer_business_question for those.",
      inputSchema: DescribeSchemaInput,
      outputSchema: DescribeSchemaOutput,
      annotations: READ_ONLY,
    },
    async () =>
      guarded("describe the database", async () => {
        const tables = await describeSchema(caller.orgId);
        const text = tables
          .map((t) => `${t.table} (${t.rowsInYourCompany} rows): ${t.about} Key: (${t.primaryKey.join(", ")}).` +
            (t.foreignKeys.length ? ` Links: ${t.foreignKeys.map((f) => `(${f.columns.join(", ")}) → ${f.references.table}`).join("; ")}.` : ""))
          .join("\n");
        return { content: [{ type: "text", text }], structuredContent: { tables } };
      }),
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question",
      description:
        "Answers one of ten fixed questions about the user's company's sales, from the normalized database: " +
        `${questionList}. ` +
        "Use it for any question about revenue, orders, products, customers, categories, cities or prices. Pick the closest question; " +
        "if the user's question needs two, call it twice. Amounts are in Pakistani rupees (PKR). It never accepts SQL.",
      inputSchema: AnswerInput,
      outputSchema: AnswerOutput,
      annotations: READ_ONLY,
    },
    async ({ question, year, limit }) =>
      guarded("answer the question", async () => {
        const { rows, year: covered, hasData } = await answerQuestion(caller.orgId, question, { year, limit });
        const title = QUESTIONS[question].title;
        if (!hasData) return toolError(NO_DATA);
        if (!rows.length) {
          const empty = question === "lapsed_customers" ? "No lapsed customers: everyone ordered in the last 60 days of data." : `No orders in ${covered}. Try another year.`;
          return { content: [{ type: "text", text: `${title}: ${empty}` }], structuredContent: { question, title, year: covered, currency: "PKR" as const, rows } };
        }
        const text = `${title}${covered ? ` (${covered})` : ""}, amounts in PKR:\n${rowsAsText(rows)}`;
        return { content: [{ type: "text", text }], structuredContent: { question, title, year: covered, currency: "PKR" as const, rows } };
      }),
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the normalized design",
      description:
        "Runs the same question against the original flat spreadsheet and against the normalized tables, and lists every difference with the anomaly behind it " +
        "(a customer with two cities, a product in two categories, several products in one cell, totals that don't match). " +
        "Use it when the user asks why the old spreadsheet gave different or contradictory answers, or why normalization matters.",
      inputSchema: CompareInput,
      outputSchema: CompareOutput,
      annotations: READ_ONLY,
    },
    async ({ comparison }) =>
      guarded("compare the designs", async () => {
        const result = await compareDesigns(caller.orgId, comparison);
        if (!result.flat.length && !result.normalized.length) return toolError(NO_DATA);
        const text = result.differences.length
          ? `Comparing ${COMPARISONS[comparison]}: ${result.differences.length} difference(s).\n${result.differences.map((d) => `- ${d}`).join("\n")}`
          : `Comparing ${COMPARISONS[comparison]}: the spreadsheet and the normalized tables agree.`;
        return { content: [{ type: "text", text }], structuredContent: { comparison, ...result } };
      }),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "Lists the people in the user's current company, with each person's name, email, role (admin or member) and join date. " +
        "Admins only: for anyone else it returns an error saying so. " +
        "Use it when an admin asks who is in their company or team, or what role someone has.",
      inputSchema: ListCompanyMembersInput,
      outputSchema: ListCompanyMembersOutput,
      annotations: READ_ONLY,
    },
    async () => {
      // The role was read from the database for this request (src/caller.ts), so a user
      // demoted a moment ago is already refused here.
      if (caller.role !== "admin") {
        return toolError(
          "Forbidden (403): only a company admin can list the company's members, and you are a member. " +
            "Don't retry; tell the user to ask one of their company's admins.",
        );
      }
      try {
        const output = await listCompanyMembers(caller.orgId);
        const lines = output.members.map((m) => `- ${m.name} <${m.email}>, ${m.role}, joined ${m.joinedAt}`);
        const text = [`${output.members.length} member(s) in this company:`, ...lines, ...(output.truncated ? [`Only the first ${MEMBER_LIST_LIMIT} are shown.`] : [])].join("\n");
        return { content: [{ type: "text", text }], structuredContent: output };
      } catch (error) {
        console.error(JSON.stringify({ event: "members_lookup_error", error: String(error) }));
        return toolError("Couldn't read the company's members because the sign-in database failed. Try again in a moment.");
      }
    },
  );
}

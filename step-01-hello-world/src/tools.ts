import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// One Zod schema per input and output: it gives the TypeScript type, the runtime check
// and the JSON Schema the model reads, so the three can never disagree.
const GreetInput = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("The name of the person to greet, for example \"Ayesha\"."),
});
const GreetOutput = z.object({ greeting: z.string() });

const GetTimeInput = z.object({
  timezone: z
    .string()
    .max(64)
    .optional()
    .describe(
      "An IANA timezone name, for example \"Asia/Karachi\" or \"Europe/London\". Leave it out (or empty) for UTC.",
    ),
});
const GetTimeOutput = z.object({
  timezone: z.string(),
  iso: z.string().describe("The current instant in ISO 8601, always in UTC."),
  local: z.string().describe("The current date and time in the requested timezone."),
});

// Registers every tool on a fresh server. Called once per request by the factory in index.ts.
export function registerTools(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Returns a short, friendly greeting for one person. Use it when the user asks you to greet or say hello to someone by name.",
      inputSchema: GreetInput,
      outputSchema: GreetOutput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const output = { greeting: `Hello, ${name}! Welcome to Stockroom.` };
      return {
        content: [{ type: "text", text: output.greeting }],
        structuredContent: output,
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Returns the current date and time, in UTC or in a given IANA timezone. Use it when the user asks what time or date it is, here or in another city or region.",
      inputSchema: GetTimeInput,
      outputSchema: GetTimeOutput,
      // Not idempotent: the answer changes every second.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      // Clients often send "" when a person clears the field, and they mean "no timezone",
      // so an empty or blank value falls back to UTC, the same as leaving it out.
      const zone = timezone?.trim() || "UTC";
      const now = new Date();
      let local: string;
      try {
        local = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // A recoverable error the model can act on, instead of an opaque crash.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${zone}" is not a valid IANA timezone. Use a name like "Asia/Karachi" or "America/New_York", or leave timezone out for UTC.`,
            },
          ],
        };
      }
      const output = { timezone: zone, iso: now.toISOString(), local };
      return {
        // The UTC format already ends in "UTC", so only name other zones, to avoid "UTC (UTC)".
        content: [{ type: "text", text: zone === "UTC" ? `It is ${local}.` : `It is ${local} (${zone}).` }],
        structuredContent: output,
      };
    },
  );
}

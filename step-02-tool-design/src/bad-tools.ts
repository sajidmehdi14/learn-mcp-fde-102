import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

// ⚠️ A DELIBERATELY BAD tool, for teaching only (step 02, prompt 6).
// It does the same job as get_note in tools.ts, designed the way many first servers are.
// index.ts never calls registerBadTools, so the model never sees this tool.
// Compare it with get_note, and read tool-design-comparison.md for why it loses.

export function registerBadTools(server: McpServer): void {
  server.registerTool(
    // Bad name: "lookup" could mean notes, customers, orders or the weather.
    "lookup",
    {
      // Bad description: says nothing about what it looks up, what comes back,
      // when to use it, or which tool to use instead.
      description: "Lookup tool",
      // Bad schema: one free-text field with no description, no format and no limits,
      // plus a flag that silently changes what the tool does.
      inputSchema: z.object({
        q: z.string(),
        all: z.boolean().optional(),
      }),
      // No outputSchema and no annotations: the client can't check the result,
      // and has to assume the tool might change or delete data.
    },
    async ({ q, all }) => {
      // Mixed jobs: with all=true it lists everything, otherwise it reads one note.
      if (all) {
        const page = await env.NOTES.list({ prefix: "note:" });
        // Dumps the raw KV response: internal key names, no titles, no paging.
        return { content: [{ type: "text", text: JSON.stringify(page) }] };
      }
      const note = await env.NOTES.get("note:" + q);
      // Not found comes back as plain "null", which looks like success
      // and gives the model nothing to try next.
      return { content: [{ type: "text", text: String(note) }] };
    },
  );
}

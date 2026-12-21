import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// The prompts: the user decides when to use them, usually by picking one from a slash menu.
// A prompt only builds messages. It reads nothing and changes nothing; the model does the
// work afterwards, with the tools and resources.

// Prompt arguments are always strings in MCP, so the schema is a string too.
const SummarizeNotesArgs = z.object({
  tag: z
    .string()
    .trim()
    .max(50)
    .optional()
    .describe(
      "Optional. A word or name to focus on, such as a customer (\"Karachi Foods\"). Only notes that mention it are summarized. Leave it out to summarize every note.",
    ),
});

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "A summary of the saved notes, grouped by customer, with the follow-ups they need. Optionally only the notes that mention one word or name.",
      argsSchema: SummarizeNotesArgs,
    },
    ({ tag }) => {
      // Notes have no tags yet, so "tag" is a keyword: a note matches if its title or text
      // mentions it. An empty or blank tag means "all notes", the same as leaving it out.
      const focus = tag
        ? `Only include notes whose title or text mentions "${tag}" (ignore case). If none do, say that no notes mention "${tag}" and stop.`
        : "Include every note.";

      const text = [
        "Summarize my saved Stockroom notes.",
        "",
        "How to get them:",
        "1. Call list_notes to see every note's ID and title. If it returns a nextCursor, call it again with that cursor until you have them all.",
        "2. Read each note's full text, either with get_note or by reading its note://{id} resource.",
        `3. ${focus}`,
        "",
        "How to write the summary:",
        "- Group the notes by customer (or \"General\" when no customer is named).",
        "- For each group, give the key facts in one or two lines, then any follow-ups as a short checklist.",
        "- Name the note each point comes from, by its title, so I can check it.",
        "- Use only what the notes say. Don't guess missing details; say what is missing instead.",
        "- If there are no notes at all, just say so.",
      ].join("\n");

      return {
        description: tag ? `Summary of the notes that mention "${tag}"` : "Summary of all notes",
        messages: [{ role: "user", content: { type: "text", text } }],
      };
    },
  );
}

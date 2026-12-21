import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

// Notes live in Workers KV (the NOTES binding), never in the Worker's memory.
// Online, Cloudflare runs many copies of this Worker in many places and may start or stop
// any of them at any time, so a note kept in a variable would be visible to only one copy
// and would vanish when that copy stops. KV is shared by every copy and outlasts them all.

// Each note is stored under "note:<id>". The value is the whole note as JSON, and the
// key's metadata holds the small summary (title, createdAt), so list_notes can show
// every note without reading each value.
const KEY_PREFIX = "note:";

type Note = { id: string; title: string; body: string; createdAt: string };
type NoteSummary = Pick<Note, "id" | "title" | "createdAt">;

// One Zod schema per input: it gives the TypeScript type, the runtime check and the
// JSON Schema the model reads.
const NoteId = z
  .uuid()
  .describe("The note's ID, as returned by create_note or list_notes, for example \"3f2b8c1e-…\".");

const ListNotesInput = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe("How many notes to return, from 1 to 50. Defaults to 20."),
  cursor: z
    .string()
    .max(1024)
    .optional()
    .describe("Leave it out for the first page. To get the next page, pass the nextCursor from the previous list_notes result."),
});

const GetNoteInput = z.object({ id: NoteId });

const CreateNoteInput = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("A short title for the note, up to 100 characters, for example \"Call Karachi Foods about the late order\"."),
  body: z
    .string()
    .trim()
    .min(1)
    .max(5000)
    .describe("The text of the note, up to 5,000 characters."),
});

const DeleteNoteInput = z.object({ id: NoteId });

// Output schemas. The client receives the same data twice: as structuredContent, checked
// against these schemas, for programs and widgets, and as a short text summary for the
// model and for clients that don't read structuredContent yet.
const NoteSchema = z.object({
  id: z.string().describe("The note's ID. Pass it to get_note or delete_note."),
  title: z.string(),
  body: z.string(),
  createdAt: z.string().describe("When the note was created, in ISO 8601 (UTC)."),
});
const NoteSummarySchema = NoteSchema.omit({ body: true });

const ListNotesOutput = z.object({
  notes: z.array(NoteSummarySchema),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass this as cursor to get the next page. null means there are no more notes."),
});
const GetNoteOutput = NoteSchema;
const CreateNoteOutput = NoteSummarySchema;
const DeleteNoteOutput = z.object({ id: z.string(), deleted: z.literal(true) });

// Registers every tool on a fresh server. Called once per request by the factory in index.ts.
export function registerTools(server: McpServer): void {
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "Lists the saved notes, showing each note's ID, title and creation time, but not its text. " +
        "Use it when the user wants to see, browse or count their notes, or to find a note's ID by its title. " +
        "To read one note's full text, use get_note instead.",
      inputSchema: ListNotesInput,
      outputSchema: ListNotesOutput,
      // Only reads, so a client may run it without asking. Same call, same answer.
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ limit, cursor }) => {
      const page = await env.NOTES.list<NoteSummary>({ prefix: KEY_PREFIX, limit, cursor });
      const notes = page.keys.flatMap((key) => (key.metadata ? [key.metadata] : []));
      const nextCursor = page.list_complete ? null : page.cursor;
      const output = { notes, nextCursor };
      const lines = notes.map((n) => `- ${n.title} (ID ${n.id}, created ${n.createdAt})`);
      const text =
        notes.length === 0
          ? "There are no notes yet."
          : [`${notes.length} note(s):`, ...lines, ...(nextCursor ? ["There are more: pass nextCursor to see them."] : [])].join("\n");
      return { content: [{ type: "text", text }], structuredContent: output };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read a note",
      description:
        "Returns one note in full: its title, text and creation time. " +
        "Use it when the user wants to read or quote a specific note and you have its ID. " +
        "If you only know the title, call list_notes first to find the ID.",
      inputSchema: GetNoteInput,
      outputSchema: GetNoteOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await env.NOTES.get<Note>(KEY_PREFIX + id, "json");
      if (!note) {
        return {
          isError: true,
          content: [{ type: "text", text: `No note has the ID ${id}. Call list_notes to see the notes that exist.` }],
        };
      }
      return {
        content: [{ type: "text", text: `${note.title} (created ${note.createdAt})\n\n${note.body}` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Saves a new note with a title and text, and returns the new note's ID. " +
        "Use it when the user asks you to write down, save, record or remember something as a note. " +
        "It always creates a new note; it does not change an existing one.",
      inputSchema: CreateNoteInput,
      outputSchema: CreateNoteOutput,
      // It writes, but only adds: nothing existing is changed or lost.
      // Not idempotent: calling it twice saves two notes.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ title, body }) => {
      const note: Note = { id: crypto.randomUUID(), title, body, createdAt: new Date().toISOString() };
      const metadata: NoteSummary = { id: note.id, title: note.title, createdAt: note.createdAt };
      await env.NOTES.put(KEY_PREFIX + note.id, JSON.stringify(note), { metadata });
      return {
        content: [{ type: "text", text: `Created note "${note.title}" with ID ${note.id}.` }],
        structuredContent: metadata,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently deletes one note by its ID. It cannot be undone. " +
        "Use it only when the user clearly asks to delete or remove a specific note. " +
        "If you only know the title, call list_notes first to find the ID.",
      inputSchema: DeleteNoteInput,
      outputSchema: DeleteNoteOutput,
      // Destructive: a client should ask the user before running it.
      // Idempotent: deleting the same note again changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const key = KEY_PREFIX + id;
      // KV's delete succeeds even for a missing key, so check first to tell the model
      // whether anything was actually deleted.
      if ((await env.NOTES.get(key)) === null) {
        return {
          isError: true,
          content: [{ type: "text", text: `No note has the ID ${id}, so nothing was deleted. Call list_notes to see the notes that exist.` }],
        };
      }
      await env.NOTES.delete(key);
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true as const },
      };
    },
  );
}

import type { McpServer, ServerNotifier } from "@modelcontextprotocol/server";
import type { Caller } from "./caller.js";
import { z } from "zod";
import { listCompanyMembers, MEMBER_LIST_LIMIT } from "./members.js";
import { deleteNote, getNote, listNotes, saveNote } from "./notes.js";

// The tools: the model decides when to call them. The notes themselves are stored by
// notes.ts, which the resources in resources.ts use too.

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

// A recoverable error: isError tells the model the call failed, and the text tells it
// what to do next, so a failure becomes a next step instead of a dead end.
function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

const NOT_FOUND_HINT =
  "Call list_notes to see the notes that exist. A note saved in the last minute may not be visible everywhere yet, so if it was just created, try again shortly.";

// Runs one tool's work and turns an unexpected failure (KV unreachable, rate-limited, or a
// stored value that can't be read) into a recoverable error. The full error goes to the
// Worker's logs for us; the model gets a short message without internal details.
async function guarded<T>(action: string, work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    console.error(JSON.stringify({ event: "notes_store_error", action, error: String(error) }));
    return toolError(`Couldn't ${action} because the notes store failed. Nothing was changed by this call. Try again in a moment.`);
  }
}

// Registers every tool on a fresh server. Called once per request by the factory in index.ts.
// `notify` publishes change events to clients holding a subscriptions/listen stream open.
// `caller` is the verified user, company and current role (src/caller.ts). Prompt 6 scopes
// every note to it.
export function registerTools(server: McpServer, notify: ServerNotifier, caller: Caller): void {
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
    async ({ limit, cursor }) =>
      guarded("list the notes", async () => {
        let page: Awaited<ReturnType<typeof listNotes>>;
        try {
          page = await listNotes(caller, { limit, cursor });
        } catch (error) {
          // KV can reject a cursor it didn't issue. Only blame the cursor if one was sent.
          if (cursor) return toolError("That cursor isn't valid. Call list_notes again without a cursor to start from the first page.");
          throw error;
        }
        const { notes, nextCursor } = page;
        const output = { notes, nextCursor };
        const lines = notes.map((n) => `- ${n.title} (ID ${n.id}, created ${n.createdAt})`);
        // An empty page after a cursor means "no more", not "no notes at all".
        const text =
          notes.length === 0
            ? cursor
              ? "No more notes: you have reached the end of the list. Call list_notes without a cursor to start again."
              : "There are no notes yet."
            : [`${notes.length} note(s):`, ...lines, ...(nextCursor ? ["There are more: pass nextCursor to see them."] : [])].join("\n");
        return { content: [{ type: "text", text }], structuredContent: output };
      }),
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
    async ({ id }) =>
      guarded("read the note", async () => {
        const note = await getNote(caller, id);
        if (!note) return toolError(`No note has the ID ${id}. ${NOT_FOUND_HINT}`);
        return {
          content: [{ type: "text", text: `${note.title} (created ${note.createdAt})\n\n${note.body}` }],
          structuredContent: note,
        };
      }),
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
    async ({ title, body }) =>
      guarded("save the note", async () => {
        const note = await saveNote(caller, title, body);
        // The list of note:// resources just changed, so tell any listening client.
        notify.resourcesChanged();
        return {
          content: [{ type: "text", text: `Created note "${note.title}" with ID ${note.id}.` }],
          structuredContent: note,
        };
      }),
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
    async ({ id }) =>
      guarded("delete the note", async () => {
        if (!(await deleteNote(caller, id))) {
          return toolError(`No note has the ID ${id}, so nothing was deleted. ${NOT_FOUND_HINT}`);
        }
        // The list of note:// resources changed, so tell listening clients to re-list.
        // There is deliberately no resourceUpdated(note://<id>) here any more: the notifier
        // sends every event to every listener on this Worker, whoever they are, so a per-note
        // event would show other users this note's ID. A per-user event channel comes later
        // (Durable Objects, step 11).
        notify.resourcesChanged();
        return {
          content: [{ type: "text", text: `Deleted note ${id}.` }],
          structuredContent: { id, deleted: true as const },
        };
      }),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "Lists the people in the user's current company, with each person's name, email, role (admin or member) and join date. " +
        "Admins only: for anyone else it returns an error saying so. " +
        "Use it when an admin asks who is in their company or team, or what role someone has. It doesn't show anyone's notes.",
      inputSchema: ListCompanyMembersInput,
      outputSchema: ListCompanyMembersOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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

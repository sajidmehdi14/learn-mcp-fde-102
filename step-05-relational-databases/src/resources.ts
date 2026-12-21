import { type McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getNote, listNotes, NOTE_URI_TEMPLATE, noteUri } from "./notes.js";
import type { Caller } from "./caller.js";

// The resources: the app (host) decides when to read them, often because the user attached
// one to the chat. Unlike a tool, a resource is read, never called, and has no side effects.

// resources/list returns one page. 100 notes is plenty for this step; a real server would
// pass the client's cursor through to KV (the spec's pagination) once lists get long.
const LIST_LIMIT = 100;

// A note ID is a UUID. Anything else can't be a note, so it is "not found" before KV is asked.
const NoteId = z.uuid();

// `caller` is the verified user, company and current role (src/caller.ts). Prompt 6 scopes
// every note to it.
export function registerResources(server: McpServer, caller: Caller): void {
  server.registerResource(
    "note",
    new ResourceTemplate(NOTE_URI_TEMPLATE, {
      // resources/list: every note, as an address the app can show and attach.
      list: async () => {
        const { notes } = await listNotes(caller, { limit: LIST_LIMIT });
        return {
          resources: notes.map((note) => ({
            uri: noteUri(note.id),
            name: note.title,
            description: `Note created ${note.createdAt}`,
            mimeType: "text/markdown",
          })),
        };
      },
    }),
    {
      title: "Note",
      description: "One saved note, as Markdown: its title, when it was created, and its text.",
      mimeType: "text/markdown",
      // Notes become one user's private data in step 4, so no shared cache may keep them.
      // ttlMs 0: always re-read, because a note can be deleted at any time.
      cacheHint: { ttlMs: 0, cacheScope: "private" },
    },
    // resources/read: the note's content for one note://{id} address.
    async (uri, { id }) => {
      const parsed = NoteId.safeParse(id);
      const note = parsed.success ? await getNote(caller, parsed.data) : null;
      // The spec requires an error (-32602) for a missing resource, never empty contents,
      // because empty contents would look like a note that exists but has no text.
      if (!note) throw new ResourceNotFoundError(uri.href, `No note at ${uri.href}. List the note resources to see which exist.`);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: `# ${note.title}\n\n_Created ${note.createdAt}_\n\n${note.body}\n`,
          },
        ],
      };
    },
  );
}

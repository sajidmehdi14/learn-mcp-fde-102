import { env } from "cloudflare:workers";
import type { Caller } from "./caller.js";

// The notes store, shared by the tools (tools.ts) and the resources (resources.ts), so both
// read and write notes the same way. Nothing here knows about MCP.
//
// Notes live in Workers KV (the NOTES binding), never in the Worker's memory. Online,
// Cloudflare runs many copies of this Worker in many places and may start or stop any of
// them at any time, so a note kept in a variable would be visible to only one copy and
// would vanish when that copy stops. KV is shared by every copy and outlasts them all.
//
// Each note is stored under "org:<orgId>:user:<userId>:note:<id>". The value is the whole
// note as JSON, and the key's metadata holds the small summary (id, title, createdAt), so
// listing needs one KV call instead of reading every note.
//
// The company and user in the key come only from the verified caller (src/caller.ts), never
// from a tool argument. Every read, list, write and delete goes through ownerPrefix(), so a
// user can only ever reach keys under their own prefix: another user's note ID simply isn't
// found. Listing uses the same prefix, so it can't return anyone else's notes either.
export type NoteOwner = Pick<Caller, "orgId" | "userId">;

export function ownerPrefix(owner: NoteOwner): string {
  // IDs from Better Auth are letters and digits. Refuse anything with a ":" so an ID can never
  // reach into another key's namespace (defence in depth; it can't happen today).
  if (!owner.orgId || !owner.userId || owner.orgId.includes(":") || owner.userId.includes(":")) {
    throw new Error("Invalid note owner");
  }
  return `org:${owner.orgId}:user:${owner.userId}:note:`;
}

export type Note = { id: string; title: string; body: string; createdAt: string };
export type NoteSummary = Pick<Note, "id" | "title" | "createdAt">;

// The address of a note as an MCP resource, for example note://3f2b8c1e-....
export const NOTE_URI_TEMPLATE = "note://{id}";
export function noteUri(id: string): string {
  return `note://${id}`;
}

// One page of note summaries. Throws if KV fails or rejects the cursor; callers decide
// how to report that.
export async function listNotes(owner: NoteOwner, options: { limit: number; cursor?: string }) {
  const page = await env.NOTES.list<NoteSummary>({ prefix: ownerPrefix(owner), limit: options.limit, cursor: options.cursor });
  // A key without metadata would have been written by something other than saveNote, so skip it.
  const notes = page.keys.flatMap((key) => (key.metadata ? [key.metadata] : []));
  const nextCursor = page.list_complete ? null : page.cursor;
  return { notes, nextCursor };
}

// The full note, or null if no note has this ID.
export async function getNote(owner: NoteOwner, id: string): Promise<Note | null> {
  return env.NOTES.get<Note>(ownerPrefix(owner) + id, "json");
}

export async function saveNote(owner: NoteOwner, title: string, body: string): Promise<NoteSummary> {
  const note: Note = { id: crypto.randomUUID(), title, body, createdAt: new Date().toISOString() };
  const summary: NoteSummary = { id: note.id, title: note.title, createdAt: note.createdAt };
  await env.NOTES.put(ownerPrefix(owner) + note.id, JSON.stringify(note), { metadata: summary });
  return summary;
}

// Returns false if there was no such note. KV's delete succeeds even for a missing key,
// so check first, to tell the caller whether anything was actually deleted.
export async function deleteNote(owner: NoteOwner, id: string): Promise<boolean> {
  const key = ownerPrefix(owner) + id;
  if ((await env.NOTES.get(key)) === null) return false;
  await env.NOTES.delete(key);
  return true;
}

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { connect, mcpPost, signUp } from "./helpers.js";

// Each user sees and changes only their own notes, and only admins can list a company's
// members. Every check goes through /mcp with a real access token, as a client would.

type ToolResult = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };

async function callTool(token: string, tool: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const response = await mcpPost(token, 1, "tools/call", { name: tool, arguments: args }, tool);
  expect(response.status).toBe(200);
  return ((await response.json()) as { result: ToolResult }).result;
}

async function readResource(token: string, uri: string) {
  return (await (await mcpPost(token, 1, "resources/read", { uri }, uri)).json()) as { error?: { code: number } };
}

async function createNote(token: string, title: string): Promise<string> {
  const result = await callTool(token, "create_note", { title, body: `${title} body` });
  expect(result.isError).toBeFalsy();
  return result.structuredContent!.id as string;
}

// Signs up a new user and moves them into `orgId` as a plain member (an admin inviting
// them, done straight in the database for the test). Returns their access token.
async function memberOf(orgId: string): Promise<string> {
  const user = await signUp();
  await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ?1`).bind(user.userId).run();
  await env.DB.prepare(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?1, ?2, ?3, 'member', ?4)`)
    .bind(crypto.randomUUID(), orgId, user.userId, Date.now())
    .run();
  return (await connect(user.email)).accessToken;
}

describe("notes are per user", () => {
  it("a user in another company can't list, read, delete or open a note", async () => {
    const alice = await connect();
    const bob = await connect(); // a different user with their own company
    const id = await createNote(alice.accessToken, "Alice's secret");

    const bobList = await callTool(bob.accessToken, "list_notes");
    expect(bobList.structuredContent!.notes).toEqual([]);
    expect((await callTool(bob.accessToken, "get_note", { id })).isError).toBe(true);
    expect((await callTool(bob.accessToken, "delete_note", { id })).isError).toBe(true);
    expect((await readResource(bob.accessToken, `note://${id}`)).error?.code).toBe(-32602);

    // Alice still has it, untouched.
    const aliceNote = await callTool(alice.accessToken, "get_note", { id });
    expect(aliceNote.structuredContent!.title).toBe("Alice's secret");
  });

  it("two users in the same company still can't see each other's notes", async () => {
    const admin = await connect();
    const member = await memberOf(admin.claims["https://stockroom.example/org_id"] as string);
    const id = await createNote(admin.accessToken, "Admin's own note");

    expect((await callTool(member, "list_notes")).structuredContent!.notes).toEqual([]);
    expect((await callTool(member, "get_note", { id })).isError).toBe(true);

    // And the other way round.
    const memberNoteId = await createNote(member, "Member's own note");
    expect((await callTool(admin.accessToken, "get_note", { id: memberNoteId })).isError).toBe(true);
  });

  it("stores notes under the company and user from the token", async () => {
    const user = await connect();
    const id = await createNote(user.accessToken, "Where am I stored?");
    const key = `org:${user.claims["https://stockroom.example/org_id"]}:user:${user.claims.sub}:note:${id}`;
    expect(await env.NOTES.get(key)).not.toBeNull();
    expect(await env.NOTES.get(`note:${id}`)).toBeNull(); // the old, shared key is not used
  });
});

describe("list_company_members is admin only", () => {
  it("lists the company's members for an admin", async () => {
    const admin = await connect();
    await memberOf(admin.claims["https://stockroom.example/org_id"] as string);
    const result = await callTool(admin.accessToken, "list_company_members");
    expect(result.isError).toBeFalsy();
    const members = result.structuredContent!.members as { email: string; role: string }[];
    expect(members.map((m) => m.role).sort()).toEqual(["admin", "member"]);
    expect(members.some((m) => m.email === admin.email)).toBe(true);
  });

  it("refuses a member with a 403-style error", async () => {
    const admin = await connect();
    const member = await memberOf(admin.claims["https://stockroom.example/org_id"] as string);
    const result = await callTool(member, "list_company_members");
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Forbidden (403)");
    expect(result.structuredContent).toBeUndefined();
  });

  it("refuses an admin on the very next call after they are demoted", async () => {
    const admin = await connect();
    expect((await callTool(admin.accessToken, "list_company_members")).isError).toBeFalsy();
    await env.DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ?1`).bind(admin.claims.sub).run();
    expect((await callTool(admin.accessToken, "list_company_members")).isError).toBe(true);
  });
});

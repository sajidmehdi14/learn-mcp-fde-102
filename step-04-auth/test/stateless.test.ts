import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BASE, connect } from "./helpers.js";

// The generated types (cf workers types) mark the default export as optional,
// so check once that it exists rather than assume it in every test.
function defaultExport() {
  const handler = exports.default;
  if (!handler) throw new Error("src/index.ts has no default export");
  return handler;
}
const worker = defaultExport();

// Every /mcp call needs an access token now (prompt 5). One signed-up user for this file.
const TOKEN = (await connect()).accessToken;

// Every request carries the protocol version and client details itself (2026-07-28 spec),
// because there is no handshake and no session.
const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};

async function callTool(id: number, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const response = await worker.fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      // A real HTTP request always has a Host header, and the handler refuses requests
      // without one (it guards against DNS rebinding). An in-runtime fetch doesn't add it.
      Host: "localhost:5173",
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      // The server checks these headers against the JSON body.
      "Mcp-Method": "tools/call",
      "Mcp-Name": tool,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: tool, arguments: args, _meta: meta },
    }),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { id: number; result: ToolResult };
  // The JSON-RPC id must match too, so no response was swapped with another request's.
  expect(body.id).toBe(id);
  return body.result;
}

// Reads a result's structuredContent, the typed data checked against the tool's outputSchema.
function json<T>(result: ToolResult): T {
  if (!result.structuredContent) throw new Error(`No structuredContent in: ${result.content[0]?.text}`);
  return result.structuredContent as T;
}

function createdId(result: ToolResult): string {
  return json<{ id: string }>(result).id;
}

describe("stateless /mcp", () => {
  it("answers 20 concurrent create_note calls, each with its own note", async () => {
    const titles = Array.from({ length: 20 }, (_, i) => `Order ${i + 1}`);

    // Fire all 20 at once, so they overlap inside the same Worker.
    const results = await Promise.all(
      titles.map((title, i) => callTool(i + 1, "create_note", { title, body: `Notes for ${title}` })),
    );

    // Each response names its own title, and each note reads back with its own body.
    for (const [i, result] of results.entries()) {
      expect(result.content[0]?.text).toContain(`"${titles[i]}"`);
      const note = json<{ body: string }>(await callTool(100 + i, "get_note", { id: createdId(result) }));
      expect(note.body).toBe(`Notes for ${titles[i]}`);
    }
  });

  it("returns 404 for any path other than /mcp", async () => {
    const response = await worker.fetch("http://localhost/");
    expect(response.status).toBe(404);
  });
});

describe("notes", () => {
  it("lists every tool with an output schema and the right annotations", async () => {
    const response = await worker.fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        Host: "localhost:5173",
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/list",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta } }),
    });
    type Tool = { name: string; outputSchema?: object; annotations?: Record<string, boolean> };
    const { result } = (await response.json()) as { result: { tools: Tool[] } };
    const byName = Object.fromEntries(result.tools.map((t) => [t.name, t]));

    for (const tool of result.tools) expect(tool.outputSchema).toBeDefined();
    expect(byName.list_notes?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get_note?.annotations?.readOnlyHint).toBe(true);
    expect(byName.create_note?.annotations?.readOnlyHint).toBe(false);
    expect(byName.delete_note?.annotations?.destructiveHint).toBe(true);
  });

  it("creates, lists, reads and deletes a note, and it stays gone", async () => {
    const created = await callTool(1, "create_note", { title: "  Call Karachi Foods  ", body: "About the late order." });
    const id = createdId(created);

    // limit 50: this file's user already has the 20 notes from the concurrency test above.
    const listed = json<{ notes: { id: string; title: string }[] }>(await callTool(2, "list_notes", { limit: 50 }));
    // The title was trimmed by the schema before it was saved.
    expect(listed.notes).toContainEqual(expect.objectContaining({ id, title: "Call Karachi Foods" }));

    const note = json<{ body: string }>(await callTool(3, "get_note", { id }));
    expect(note.body).toBe("About the late order.");

    const deleted = await callTool(4, "delete_note", { id });
    expect(deleted.isError).toBeFalsy();
    expect(json(deleted)).toEqual({ id, deleted: true });

    const again = await callTool(5, "get_note", { id });
    expect(again.isError).toBe(true);
    expect(again.content[0]?.text).toContain("list_notes");
  });

  it("refuses to delete a note that does not exist", async () => {
    const result = await callTool(1, "delete_note", { id: crypto.randomUUID() });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("nothing was deleted");
  });

  it("pages through notes with nextCursor", async () => {
    for (let i = 0; i < 3; i++) await callTool(i + 1, "create_note", { title: `Page ${i}`, body: "x" });
    const first = json<{ notes: unknown[]; nextCursor: string | null }>(await callTool(10, "list_notes", { limit: 2 }));
    expect(first.notes).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
  });

  it("rejects an empty title before anything is saved", async () => {
    const result = await callTool(1, "create_note", { title: "   ", body: "x" });
    expect(result.isError).toBe(true);
  });
});

describe("errors the model can act on", () => {
  afterEach(() => vi.restoreAllMocks());

  it("names the bad field when the input is invalid", async () => {
    const result = await callTool(1, "create_note", { title: "a".repeat(101), body: "x" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("title");
  });

  it("says 'no more notes', not 'no notes', on an empty page after a cursor", async () => {
    const result = await callTool(1, "list_notes", { cursor: "not-a-real-cursor" });
    expect(result.content[0]?.text).not.toContain("There are no notes yet");
  });

  it("turns a KV failure into a recoverable error without internal details", async () => {
    vi.spyOn(env.NOTES, "put").mockRejectedValue(new Error("KV PUT failed: 429 Too Many Requests"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await callTool(1, "create_note", { title: "t", body: "b" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("Try again in a moment");
    expect(result.content[0]?.text).not.toContain("429");
    // The full error still reaches the Worker's logs.
    expect(log).toHaveBeenCalledWith(expect.stringContaining("429"));
  });
});

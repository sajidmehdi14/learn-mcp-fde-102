import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE, connect } from "./helpers.js";

// The generated types mark the default export as optional, so check once that it exists.
function defaultExport() {
  const handler = exports.default;
  if (!handler) throw new Error("src/index.ts has no default export");
  return handler;
}
const worker = defaultExport();

// Every /mcp call needs an access token now (prompt 5). One signed-up user for this file.
const TOKEN = (await connect()).accessToken;

// Every request carries the protocol version and client details itself (2026-07-28 spec).
const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

type RpcReply = { id: number; result?: Record<string, unknown>; error?: { code: number; message: string } };

// Sends one JSON-RPC request to /mcp. `name` fills the Mcp-Name header that the server
// checks against the body (the tool name, or the resource URI for resources/read).
function post(id: number, method: string, params: Record<string, unknown>, name?: string): Promise<Response> {
  return worker.fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      Host: "localhost:5173",
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(name ? { "Mcp-Name": name } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }),
  });
}

async function rpc(id: number, method: string, params: Record<string, unknown> = {}, name?: string): Promise<RpcReply> {
  return (await (await post(id, method, params, name)).json()) as RpcReply;
}

async function createNote(title: string, body: string): Promise<string> {
  const reply = await rpc(1, "tools/call", { name: "create_note", arguments: { title, body } }, "create_note");
  const id = (reply.result?.structuredContent as { id?: string } | undefined)?.id;
  if (!id) throw new Error(`create_note failed: ${JSON.stringify(reply)}`);
  return id;
}

type Listed = { uri: string; name: string; mimeType?: string };

describe("notes as resources", () => {
  it("publishes the note://{id} template", async () => {
    const reply = await rpc(1, "resources/templates/list");
    const templates = reply.result?.resourceTemplates as { uriTemplate: string }[];
    expect(templates).toContainEqual(expect.objectContaining({ uriTemplate: "note://{id}" }));
  });

  it("lists a new note and reads it back as Markdown", async () => {
    const id = await createNote("Karachi Foods visit", "They want a 5% credit.");
    const uri = `note://${id}`;

    const listed = (await rpc(2, "resources/list")).result?.resources as Listed[];
    expect(listed).toContainEqual(expect.objectContaining({ uri, name: "Karachi Foods visit", mimeType: "text/markdown" }));

    const read = await rpc(3, "resources/read", { uri }, uri);
    const [content] = read.result?.contents as { uri: string; text: string }[];
    expect(content?.uri).toBe(uri);
    expect(content?.text).toContain("# Karachi Foods visit");
    expect(content?.text).toContain("They want a 5% credit.");
  });

  it("answers -32602 for a note that doesn't exist, and for an address that can't be a note", async () => {
    for (const uri of [`note://${crypto.randomUUID()}`, "note://not-a-uuid"]) {
      const reply = await rpc(1, "resources/read", { uri }, uri);
      expect(reply.error?.code).toBe(-32602);
    }
  });
});

describe("list-changed notifications", () => {
  // Delivery itself (create a note in one request, see the notification on the listen stream
  // of another) is checked by hand with curl against npm run dev; see NOTES.md. It can't be
  // tested here: the Vitest runtime treats the listen stream and the create_note call as two
  // requests and refuses to let one write into the other's stream ("Cannot perform I/O on
  // behalf of a different request"), while cf dev delivers it.
  it("opens a listen stream and agrees to send resource list changes", async () => {
    const listen = await post(7, "subscriptions/listen", { notifications: { resourcesListChanged: true } });
    expect(listen.headers.get("Content-Type")).toContain("text/event-stream");
    const events = sseMessages(listen);

    // The first message must be the acknowledgment, carrying our request ID (7) and
    // the filter the server agreed to honor: proof that it declares listChanged.
    const ack = await events.next();
    expect(ack.method).toBe("notifications/subscriptions/acknowledged");
    expect((ack.params as { notifications?: unknown }).notifications).toEqual({ resourcesListChanged: true });
    expect((ack.params as { _meta: Record<string, unknown> })._meta["io.modelcontextprotocol/subscriptionId"]).toBe(7);

    await events.close();
  });
});

describe("the summarize_notes prompt", () => {
  type PromptReply = { messages: { role: string; content: { type: string; text: string } }[] };

  it("is listed with one optional tag argument", async () => {
    const prompts = (await rpc(1, "prompts/list")).result?.prompts as { name: string; arguments?: { name: string; required?: boolean }[] }[];
    const prompt = prompts.find((p) => p.name === "summarize_notes");
    expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "tag" })]);
    expect(prompt?.arguments?.[0]?.required).not.toBe(true);
  });

  it("asks for every note, through the tools and resources, when no tag is given", async () => {
    const result = (await rpc(2, "prompts/get", { name: "summarize_notes" }, "summarize_notes")).result as PromptReply;
    const text = result.messages[0]?.content.text ?? "";
    expect(result.messages[0]?.role).toBe("user");
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("note://{id}");
    expect(text).toContain("Include every note.");
  });

  it("focuses on the tag when one is given", async () => {
    const reply = await rpc(3, "prompts/get", { name: "summarize_notes", arguments: { tag: "  Karachi Foods " } }, "summarize_notes");
    const text = (reply.result as PromptReply).messages[0]?.content.text ?? "";
    expect(text).toContain('mentions "Karachi Foods"');
  });

  it("rejects a tag longer than 50 characters", async () => {
    const reply = await rpc(4, "prompts/get", { name: "summarize_notes", arguments: { tag: "x".repeat(51) } }, "summarize_notes");
    expect(reply.error?.code).toBe(-32602);
  });
});

// Reads JSON-RPC messages from a server-sent events stream, one `data:` line at a time.
function sseMessages(response: Response) {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  return {
    async next(): Promise<{ method?: string; params?: Record<string, unknown> }> {
      for (;;) {
        const end = buffer.indexOf("\n\n");
        if (end !== -1) {
          const event = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = event.split("\n").find((line) => line.startsWith("data:"));
          if (data) return JSON.parse(data.slice(5));
          continue;
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("The stream closed before the next message");
        buffer += value;
      }
    },
    close: () => reader.cancel(),
  };
}

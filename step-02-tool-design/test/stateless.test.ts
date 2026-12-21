import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// The generated types (cf workers types) mark the default export as optional,
// so check once that it exists rather than assume it in every test.
function defaultExport() {
  const handler = exports.default;
  if (!handler) throw new Error("src/index.ts has no default export");
  return handler;
}
const worker = defaultExport();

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
  const response = await worker.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // A real HTTP request always has a Host header, and the handler refuses requests
      // without one (it guards against DNS rebinding). An in-runtime fetch doesn't add it.
      Host: "localhost",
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

describe("stateless /mcp", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);

    // Fire all 20 at once, so they overlap inside the same Worker.
    const results = await Promise.all(names.map((name, i) => callTool(i + 1, "greet", { name })));

    results.forEach((result, i) => {
      expect(result.structuredContent?.greeting).toBe(`Hello, ${names[i]}! Welcome to Stockroom.`);
    });
  });

  it("returns 404 for any path other than /mcp", async () => {
    const response = await worker.fetch("http://localhost/");
    expect(response.status).toBe(404);
  });
});

describe("get_time", () => {
  it("treats a missing, empty or blank timezone as UTC", async () => {
    for (const args of [{}, { timezone: "" }, { timezone: "   " }]) {
      const result = await callTool(1, "get_time", args);
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent?.timezone).toBe("UTC");
    }
  });

  it("returns a recoverable error for an unknown timezone", async () => {
    const result = await callTool(1, "get_time", { timezone: "Mars/Base" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("not a valid IANA timezone");
  });
});

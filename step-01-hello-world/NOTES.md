# Step 01 notes

**Live MCP URL:** https://learn-mcp-step-01.sajidmehdi14.workers.dev/mcp

A minimal remote MCP server on Cloudflare Workers with two tools, `greet` and `get_time`, served statelessly at `/mcp` with `createMcpHandler` and MCP SDK v2. No auth yet.

## Run, test and deploy

Run these from inside `step-01-hello-world/`:

| Command | What it does |
| --- | --- |
| `npm install` | Installs the pinned packages |
| `npm run dev` | Runs the Worker locally at `http://localhost:8787/mcp` |
| `npm run typecheck` | Regenerates `worker-configuration.d.ts` with `wrangler types`, then runs `tsc` |
| `npm test` | Runs the Vitest tests inside the Workers runtime |
| `npx wrangler login` | Signs Wrangler in to Cloudflare (once per machine) |
| `npm run deploy` | Deploys the Worker as `learn-mcp-step-01` |
| `npx wrangler tail learn-mcp-step-01` | Streams live requests to the deployed Worker |

**Test with the MCP Inspector:** run `npx @modelcontextprotocol/inspector@2.18.0`, open the URL it prints (with its token), choose **Streamable HTTP**, paste the `/mcp` URL, click **Connect**, then **Tools → List Tools**.

Opening `/mcp` in a browser shows `Method not allowed`. That is expected: a browser sends GET, and MCP clients send POST.

## Run and test locally

Use two terminals, both inside `step-01-hello-world/`.

1. **Start the server (terminal 1):** run `npm run dev` and wait for `Ready on http://localhost:8787`. The endpoint is `http://localhost:8787/mcp`. It reloads when files in `src/` change.
2. **Inspector web page (terminal 2):** run `npx @modelcontextprotocol/inspector@2.18.0` and open the printed link (with its token). Choose **Streamable HTTP** and enter `http://localhost:8787/mcp`. Then click **Connect**, open **Tools**, click **List Tools**, pick a tool and click **Run Tool**.
   - `greet` with `Ayesha` returns a greeting. An empty name returns a Zod validation error.
   - `get_time` with `Asia/Karachi` returns that zone. An empty field returns UTC. `Mars/Base` returns a clear error.
3. **Inspector CLI** (quicker for repeat checks):
   ```bash
   npx @modelcontextprotocol/inspector@2.18.0 --cli http://localhost:8787/mcp --transport http --method tools/list
   npx @modelcontextprotocol/inspector@2.18.0 --cli http://localhost:8787/mcp --transport http --method tools/call --tool-name greet --tool-arg name=Sajid
   npx @modelcontextprotocol/inspector@2.18.0 --cli http://localhost:8787/mcp --transport http --method tools/call --tool-name get_time --tool-arg timezone=Asia/Karachi
   ```
4. **Automated tests** (no dev server needed): `npm test` runs the Worker in the Workers runtime, and `npm run typecheck` checks the types.
5. **Raw HTTP with curl:** under the 2026-07-28 spec, the headers must match the body.
   ```bash
   curl -s http://localhost:8787/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: tools/call" -H "Mcp-Name: greet" -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"greet","arguments":{"name":"Sajid"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1.0"},"io.modelcontextprotocol/clientCapabilities":{}}}}'
   ```
6. **Stop:** press Ctrl+C in each terminal.

**Why Claude and ChatGPT can't use localhost:** they connect from their own cloud servers, not from my computer. The loop is: test locally with the Inspector and `npm test`, then `npm run deploy` and test in the clients on the live URL. A temporary tunnel (`cloudflared tunnel --url http://localhost:8787`) can expose a local build if ever needed.

## What the tests check

- 20 concurrent `greet` calls each get back their own name and their own JSON-RPC id.
- Any path other than `/mcp` returns 404.
- `get_time` treats a missing, empty or blank timezone as UTC.
- `get_time` returns a recoverable error for an unknown timezone such as `Mars/Base`.

## Client checks

- **ChatGPT:** added under ChatGPT Plugins as a custom MCP server with no authentication. Called `greet`, and `wrangler tail` showed the request arrive: `POST .../mcp - Ok`.
- **Claude:** added under Customize → Connectors as a custom connector with no sign-in. Called `greet`.
- Screenshots: `claude.png` and `chatgpt.png`.

## Decisions

- **The McpServer is built per request in the factory.** In SDK v2, sharing one server still passed the concurrency test, so the factory doesn't fix a bug in today's two tools. It matters from step 4, when the tools a caller sees depend on who they are, and no per-request data may outlive its request.
- **An empty timezone means UTC.** The Inspector sends `""` when you clear the field, and a person who clears it means "no timezone". I chose to fall back to UTC rather than reject `""` in the schema, because it is friendlier to people and to models.
- **Bad input gets a clear error, not a crash.** Zod rejects bad shapes (an empty name) before my code runs, and my code catches bad values (an unknown timezone) with a message that says how to fix it.

## Recap: how this step was built and run

### Build order

1. **Plan first:** list the files and choices, and approve them before any code is written.
2. **Scaffold:** `package.json` with pinned versions (`agents`, `@modelcontextprotocol/server` v2, `zod` 4, `wrangler`, `typescript` 7, `vitest`, `@cloudflare/vitest-plugin`).
3. **Configure:**
   - `wrangler.jsonc` sets the name, entry file, `compatibility_date` and observability.
   - `tsconfig.json` sets strict mode with `noEmit`. TypeScript only checks the code, and Wrangler bundles it.
4. **Generate types:** `wrangler types` writes `worker-configuration.d.ts` with the `Env` types.
5. **Entry point** (`src/index.ts`): `createMcpHandler` is built once, its factory builds a new `McpServer` on every request, `/mcp` goes to the handler, and every other path returns 404.
6. **Tools** (`src/tools.ts`): `greet` and `get_time`, each with Zod input and output schemas.
7. **Local test:** `npm run dev`, then the MCP Inspector (web page and CLI) with good and bad input.
8. **Automated tests:** Vitest inside the Workers runtime.
9. **Deploy:** `wrangler login`, register a workers.dev subdomain, `npm run deploy`.
10. **Connect the clients:** Claude (custom connector) and ChatGPT (plugin), proved with `wrangler tail`.
11. **Review:** an empty timezone means UTC, fix the wording, add tests, redeploy.

### Design

**The server**
- **Stateless:** under the 2026-07-28 spec there's no handshake or session. Each POST carries its protocol version and client details in `params._meta` and in the `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers, so any data centre can answer any request.
- **Nothing kept in module variables:** anything that must last goes in KV or Neon in later steps.
- **Host and Origin checks:** the handler guards against DNS rebinding, which is why the tests send `Host: localhost`.

**The tools**
- **Names and descriptions are prompts for the model:** they say *when* to use each tool.
- **One Zod schema per input and output** gives the TypeScript type, the runtime check and the JSON Schema the model reads. Inputs are tight: lengths are limited and the name is trimmed.
- **Annotations:** `readOnlyHint` lets clients skip confirmation. `get_time` isn't idempotent, because its answer changes every second.
- **Two outputs:** a short text answer for people and `structuredContent` that matches the `outputSchema`.
- **Errors:** Zod rejects bad shapes, and my code returns `isError: true` with a fix for bad values. Nothing crashes the server.

### How the deploy reached Cloudflare

TypeScript doesn't know about Cloudflare. Wrangler does:

1. **Identity:** `wrangler login` saved an OAuth token in `~/.config/.wrangler/config/default.toml`.
2. **Account:** Wrangler asked the Cloudflare API which accounts the token can use. There is only one, so it picked it. With several, set `account_id` in `wrangler.jsonc`.
3. **Bundle:** esbuild stripped the types and bundled `src/index.ts` and its packages into one script, which was uploaded as `learn-mcp-step-01`.
4. **Location:** Workers have no region. The script runs across Cloudflare's whole network, and each request goes to the data centre nearest the caller. That's another reason the server must be stateless. The workers.dev subdomain gives it the public URL.

### Health, logs, metrics and settings

**Dashboard:** dash.cloudflare.com → Workers & Pages → `learn-mcp-step-01`

| Where | What it shows |
| --- | --- |
| Overview / Metrics | Requests, errors, success rate, CPU and wall time: health at a glance |
| Observability → Logs | Searchable Workers Logs for every request (on because `observability.enabled` is true) |
| Deployments | Every version, with rollback |
| Settings | Domains and routes, variables and secrets, bindings, compatibility date |

**CLI:**
- `npx wrangler tail learn-mcp-step-01` shows live requests.
- `npx wrangler deployments list` and `npx wrangler versions list` show history.
- `npx wrangler versions view <id>` shows one version's details.

**Health check:** a working MCP call is the real test. If `npx @modelcontextprotocol/inspector@2.18.0 --cli <live /mcp URL> --transport http --method tools/list` lists both tools, the server is up.

**Spec:**
- **Deployment:** what is deployed comes from `wrangler.jsonc`, and you can view it in the dashboard's Settings.
- **MCP:** `tools/list` (or **List Tools** in the Inspector) shows each tool's name, description, schemas and annotations, exactly what Claude and ChatGPT read.

## Reflection

- **What I learned:** I have learnt MCP  hello world App
- **What was hard, and how I got past it:** To Test MCP and cloudflare deployment was hard
- **What I will learn next on my own:** I can develop MCP and deploy on cloudflare now easily

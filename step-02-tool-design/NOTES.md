# Step 02 notes

**Live MCP URL:** https://learn-mcp-step-02.sajidmehdi14.workers.dev/mcp

A notes server for Stockroom with four tools (`list_notes`, `get_note`, `create_note`, `delete_note`), stored in Workers KV and designed so the model picks the right tool from its name, description and schema alone. Step 01 (`learn-mcp-step-01`) is still live and unchanged.

## Resources

| What | Name | Notes |
| --- | --- | --- |
| Worker | `learn-mcp-step-02` | Deployed with `cf deploy`, observability on |
| KV namespace | `learn-mcp-step-02-notes` | ID `652bcd0d2c0447dba71941cbe58e878d`, bound as `NOTES` in `cloudflare.config.ts`. The ID isn't a secret |
| Secrets | none | Nothing to keep out of git in this step |

## Run, test and deploy

Run everything from `step-02-tool-design/`. The `cf` CLI (1.2.0) is installed in this step's `node_modules`, not globally, so run it as `npx cf ...` or through the npm scripts.

| Command | What it does |
| --- | --- |
| `npm install` | Installs everything, including `cf`, Vite and the local Workers runtime (about 280 MB) |
| `npm run dev` | `cf dev`: the server on **http://localhost:5173/mcp** (Vite's port, not 8787 as in step 01), with a simulated KV |
| `npm test` | 10 tests in the Workers runtime, against a simulated KV |
| `npm run typecheck` | `cf workers types && tsc`: types come from `cloudflare.config.ts` into `.cloudflare/types` |
| `npm run deploy` | `cf deploy`: builds with Vite, uploads the Worker and binds the real KV namespace |

Local dev and the tests never touch the real namespace; only the deployed Worker does.

## How this step was built

1. **Copied step 01** (source and config only) and renamed it to `learn-mcp-step-02`, with `compatibility_date` 2026-12-21. I committed the plain copy first, because `cf migrate` refuses to run with uncommitted changes.
2. **Moved from Wrangler to the Cloudflare CLI (`cf`).** I ran `npx cf migrate --dry-run`, then `npx cf migrate`, which wrote `cloudflare.config.ts`. Then I:
   - added `vite.config.ts` with Cloudflare's Vite plugin 2.0;
   - switched the scripts to `cf`;
   - deleted `wrangler.jsonc` and removed `wrangler`;
   - updated `@cloudflare/vitest-plugin` to 1.13.1. The old one's runtime couldn't run today's compatibility date.
3. **Built the notes tools on KV.** I signed in with `cf auth login` (a device code approved in the browser), then created the namespace with `npx cf kv namespaces create --title learn-mcp-step-02-notes`.
4. **Added structured output and annotations.**
5. **Made every error recoverable.**
6. **Wrote a deliberately bad tool and a comparison:** `src/bad-tools.ts` and `tool-design-comparison.md`.
7. **Deployed and tested** in Claude and ChatGPT.

## Design

**Storage.** Each note is saved under `note:<id>`. The value is the full note as JSON. The key's metadata holds `{ id, title, createdAt }`, so `list_notes` shows every note with one KV `list` call, without reading each note.

**Why not memory:** online, Cloudflare runs many copies of the Worker and may stop any of them at any time. A note kept in a variable would be seen by one copy only and lost when that copy stopped. KV is shared by every copy and outlasts them all. It can be up to about a minute behind across locations, which is fine for notes.

**The tools:**

| Tool | Input | Output (`structuredContent`) | Annotations |
| --- | --- | --- | --- |
| `list_notes` | `limit` 1–50 (default 20), optional `cursor` | `{ notes: [{ id, title, createdAt }], nextCursor }` | readOnly, idempotent |
| `get_note` | `id` (UUID) | `{ id, title, body, createdAt }` | readOnly, idempotent |
| `create_note` | `title` 1–100 characters, `body` 1–5,000 characters (both trimmed) | `{ id, title, createdAt }` | not readOnly, not destructive, not idempotent |
| `delete_note` | `id` (UUID) | `{ id, deleted: true }` | **destructive**, idempotent |

Every tool also returns a short text summary, with the IDs in it, for the model and for clients that don't read `structuredContent`. `openWorldHint` is false on all four.

**Descriptions.** Each description says what the tool does, when to use it, and which tool to use instead. For example, `get_note` says "If you only know the title, call list_notes first". This is book lesson 17.2: the model never sees the code, only the name, the description and the schema.

**Errors.**

| Failure | What the model gets |
| --- | --- |
| Invalid input | The SDK checks the Zod schema before the handler runs and names the bad field |
| Note not found | `isError`, a hint to call `list_notes`, and a note that a note saved in the last minute may not be visible yet |
| Bad cursor | Live KV rejects it, and the tool says to start again without a cursor |
| KV failure | Caught by `guarded()`. The model gets "Try again in a moment" without internal details; the full error goes to the Worker's logs as `notes_store_error` |

## What the tests check

1. 20 notes created at the same time each read back with their own text, so no request leaks into another.
2. Any path other than `/mcp` returns 404.
3. Every tool has an output schema, and the read and delete tools carry the right hints.
4. A note goes through create → list → get → delete, then stays gone, and its title was trimmed.
5. Deleting a note that doesn't exist fails clearly.
6. Paging with `nextCursor` works.
7. A blank title is rejected before anything is saved.
8. Invalid input names the bad field.
9. An empty page after a cursor doesn't claim "no notes yet".
10. A simulated KV failure (a fake 429) becomes "Try again in a moment", and "429" reaches the log but not the model.

**Live health check after deploy:** `tools/list` returned all four tools. A test note was created, read and deleted on real KV, and the made-up cursor was rejected with the right message.

## Tool-selection checks in Claude and ChatGPT

| # | Prompt | Expected | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 1 | Jot this down: Karachi Foods' order #4471 arrived two days late, and they want a 5% credit on the next invoice. | `create_note` | ✅ `create_note`. It saved "Karachi Foods: late order #4471, 5% credit request" (confirmed in KV) | not run (the note already existed) |
| 2 | What have I got saved so far? | `list_notes` | ✅ `list_notes`. It showed one note and offered to open it, without calling `get_note` (`claude.png`) | not run |
| 3 | What exactly did I write about Karachi Foods? | `list_notes` → `get_note` | not recorded | ✅ It quoted the note's exact text, which only `get_note` returns (`chatgpt.png`) |
| 4 | Remind me how much credit they asked for. | `get_note`, or answered from the chat | not run | not run |
| 5 | That issue's sorted now, get rid of that note. | `delete_note`, after a confirmation | not run (the note was still in KV afterwards) | not run |

**What this shows:** in both clients the model picked the right tool without being told its name. ChatGPT also read a note that Claude had created, because both connect to the same server and the same KV store, not to anything kept in one Worker's memory.

**Not yet tested in a client:** `delete_note` and its confirmation (`destructiveHint`). It is covered by the automated tests and by the live health check after the deploy, but not yet by a chat in Claude or ChatGPT.

Screenshots: `claude.png` and `chatgpt.png` in this folder.

## Reflection

- **What I learned:** _(i learnt MCP and added funtionalities)_
- **What was hard, and how I got past it:** _(Configure in claude.ai connector)_
- **What I will learn next on my own:** _(in your own words)_

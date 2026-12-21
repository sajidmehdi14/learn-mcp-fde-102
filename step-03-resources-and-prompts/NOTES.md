# Step 03 notes

**Live MCP URL:** https://learn-mcp-step-03.sajidmehdi14.workers.dev/mcp

The step 02 notes server, now offering the same notes three ways: as **tools** the model calls, as **resources** (`note://{id}`) the app or user attaches, and through one **prompt** (`summarize_notes`) the user picks.

## Resources and notifications

- **Template:** `note://{id}`. `resources/list` returns each note as `{ uri, name: title, mimeType: "text/markdown" }`, and `resources/read` returns the note as Markdown (the title as a heading, the date, then the text).
- **Not found:** a missing note, or an address that isn't a UUID, is a JSON-RPC error `-32602`, as the spec requires, never empty contents.
- **Cache hint:** `cacheScope: "private"` and `ttlMs: 0`, because notes become one user's data in step 4 and can be deleted at any time.
- **Notifications:** `create_note` sends `notifications/resources/list_changed`, and `delete_note` sends that plus `notifications/resources/updated` for the note's URI. They go only to clients holding a `subscriptions/listen` stream open on the same Worker instance, because `createMcpHandler` keeps listeners in an in-memory event bus. A listener on another instance, or in another data centre, hears nothing. That's acceptable here because the notification is only a hint to list again, and KV holds the truth. Reliable delivery needs shared state: Durable Objects (step 11) and Events (step 15).
- **What was tested where:** delivery worked with `cf dev` and on the live server (a listen stream in one request received `list_changed` when another request created a note). The automated tests only check that the listen stream opens and is acknowledged, because the Vitest runtime refuses to let one request write into another request's stream.

**Live health check after deploy (2026-12-21):** `tools/list` returned the four tools, `resources/templates/list` returned `note://{id}` and `prompts/list` returned `summarize_notes`. Two test notes were created, listed as resources and read as Markdown; a missing note returned `-32602`; the prompt focused on a tag; the listen stream received `list_changed`. Both test notes were then deleted, leaving the store empty.

## Client checks

| Check | Claude (claude.ai) | ChatGPT |
| --- | --- | --- |
| Connects to the step 03 server and calls its tools | ✅ "Used Stockroom notes (step 03)": `create_note` saved the Karachi Foods note, and it appeared in the step 03 KV store (`claude.png`) | ✅ "Stockroom notes (step 03)": `create_note` saved a second note, which also appeared in the store (`chatgpt.png`) |
| Shows notes as resources to attach | _not yet recorded_ | _not yet recorded_ |
| Shows the `summarize_notes` prompt | _not yet recorded_ | _not yet recorded_ |
| MCP Inspector (v2.18.0): prompt | ✅ Prompts tab: "Summarize my notes" with tag `Karachi Foods` built the expected user message (`inspector-prompt.png`) | |
| MCP Inspector (v2.18.0): resources | _not yet recorded_ | |

The Inspector connected over Streamable HTTP using the older 2025-11-25 protocol revision, and the server still answered, because `createMcpHandler` serves 2025-era requests statelessly by default.

Claude also mentioned "a note with this same title earlier today". That was the step 02 note, which lives in step 02's own KV store, so step 03 started empty, as intended.

## The prompt: `summarize_notes`

- **Argument:** `tag`, optional, up to 50 characters. Notes have no tags yet, so `tag` works as a keyword: a note matches if its title or text mentions it (for example `Karachi Foods`). Leave it out to summarize every note.
- **What it returns:** one user message, and nothing else. It reads no notes and changes nothing. The message tells the model to:
  1. call `list_notes`, following `nextCursor` until it has every note;
  2. read each note with `get_note` or its `note://{id}` resource;
  3. keep only the notes that mention the tag, if one was given;
  4. write a summary grouped by customer, with follow-ups as a checklist, naming the note each point comes from, and without guessing anything the notes don't say.
- **Why it only builds a message:** a prompt is a template that the *user* starts. The real work happens afterwards, when the model uses the tools and resources. So the same summary rules apply whether the user starts the prompt or just asks in their own words.

## Why MCP prompts are rarely used today

Prompts are still part of the MCP spec and aren't deprecated, but few servers ship them, and MCP's maintainers say they have mostly fallen out of use. The reasons all come from how a prompt works:

- **Only the user can start one.** The model can't choose a prompt when the task calls for it. The user has to know the prompt exists, find it (usually in a slash menu) and pick it. Most users simply type what they want, so the prompt is never used.
- **Clients show them differently, or not at all.** Each app decides how to show prompts: a slash command, a menu item, or nothing. A prompt that is easy to find in one client may be invisible in another, so it can't be relied on to reach every user.
- **It's a one-off message, not lasting know-how.** A prompt drops some text into the chat once. It doesn't stay available to guide the model through later turns.
- **A plain request does the same job.** "Summarize my notes about Karachi Foods" works without any prompt, because the model can pick the tools itself.

## How a skill served over MCP (step 10) differs

A skill is packaged know-how, such as "how to review a week of sales notes", which the server serves as a `skill://` resource next to its tools.

| | Prompt (`summarize_notes`) | Skill over MCP (step 10) |
| --- | --- | --- |
| **Who picks it** | The user, from the client's menu | The model, when the task needs it. The user doesn't have to know it exists |
| **When it loads** | Once, when the user picks it: its whole text goes into the chat | Progressive disclosure: only a short name and description are listed up front, and the full instructions load when the model decides it needs them |
| **What it is** | One message template | A playbook for using the server's tools well, which the model can follow through a whole task |
| **Who it can be for** | Everyone gets the same prompt | One shared skill for everyone, plus skills built for each company and listed only to its users, because the server knows who is calling |
| **Updates** | Changes when the server changes | Lives on the server, so it updates whenever the tools do, and users install nothing. The client checks a skill and may ask the user to approve it again when its content changes |

**Why a skill works better across clients:** it doesn't depend on a client showing a prompt menu. It is read like any other resource and chosen by the model, the same way tools are. And because the model loads it only when needed, it costs little context until it's used.

**So in this server:** `summarize_notes` stays as a small example of the prompt primitive. For a real, reusable procedure, step 10 ships a skill instead.

## Tool, resource or prompt? A review of the whole server

The question for each feature is **who should decide when it's used**: the model (a tool), the app or the user attaching data (a resource), or the user starting a task (a prompt). Two further rules settle most cases: anything that changes data must be a tool, because resources and prompts have no side effects; and anything the model has to reach by itself in the middle of a task must be a tool, because most clients don't let the model read resources on its own.

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model needs it mid-task, with arguments it chooses (`limit`, `cursor`), to find a note's ID before reading or deleting it. Read-only, so a client can run it without asking |
| `get_note` | Tool | The model's own way to read a note's full text when the user asks about it. It overlaps with the `note://{id}` resource on purpose (see below) |
| `create_note` | Tool | It writes data. Resources and prompts can't change anything, so only a tool can do this |
| `delete_note` | Tool | It destroys data, so it must be a tool, marked `destructiveHint` so the client asks the user first |
| `note://{id}` (resources/read) | Resource | A note has a fixed address and is read, not run. The user or app decides to attach it to the chat ("use this note"), and it has no side effects |
| Listing notes as resources (resources/list) | Resource | It's how the app shows the user which notes can be attached, for example in a picker |
| `summarize_notes` | Prompt | A task the user starts on purpose, the "weekly summary" managers asked for. It only builds a message; the model then does the work with the tools and resources |
| List-changed notifications | None (a utility) | Not a primitive: they tell a listening client that the resource list changed, so it can list again |

**Why `get_note` and the `note://` resource both exist:** they serve different deciders. The resource is for the user and the app ("attach this note"); the tool is for the model ("I need to read that note to answer"). Removing either would take that choice away from one of them. Both read through the same code in `notes.ts`, so they can't drift apart.

### What should move or change

1. **`summarize_notes` should become a skill in step 10.** The summary rules are reusable know-how, and as a prompt they only reach users who find the prompt in a menu. As a skill, the model would load them whenever a summary is asked for, in any client. It stays a prompt here because this step teaches the primitive.
2. **Give `list_notes` an optional keyword filter.** Today the prompt's `tag` makes the model read every note with `get_note` to check for a mention, which costs one call per note. A filter on the server (title and text) would make that one call. That changes a tool's schema, so it belongs in a later step with its own tests.
3. **Page `resources/list`.** It returns the first 100 notes and ignores the client's cursor. That's fine for this step, but a real server should pass the cursor through to KV, the same way `list_notes` does.
4. **Nothing should move from a tool to a resource.** The read tools could look like resources, but the model needs to call them by itself mid-task, and only tools allow that in every client.

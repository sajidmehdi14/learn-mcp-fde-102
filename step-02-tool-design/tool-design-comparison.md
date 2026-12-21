# Tool design: a bad tool and a good one

The same job, reading one note, designed two ways:

- **Bad:** `lookup` in [`src/bad-tools.ts`](src/bad-tools.ts). It is never registered, so the model never sees it.
- **Good:** `get_note` in [`src/tools.ts`](src/tools.ts), which the server really uses.

## Why this matters

The model never sees our code. It chooses a tool, and fills in its arguments, using only three things: the tool's **name**, its **description** and its **input schema**. (Book lesson [17.2 A tool is its description](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/a-tool-is-its-description/) covers this.) If those three are vague, the model guesses, and the guesses go wrong in ways that don't show up in testing.

## Side by side

| | Bad: `lookup` | Good: `get_note` |
| --- | --- | --- |
| **Name** | `lookup`: lookup of what? Notes, customers or orders? | `get_note`: a verb and a noun. You can tell from the name alone that it reads one note |
| **Description** | "Lookup tool" | Says what it returns (title, text, creation time), when to use it (you have the ID) and what to do otherwise ("If you only know the title, call list_notes first") |
| **Input** | `q`: any string, with no description and no limit | `id`: must be a UUID, described as "as returned by create_note or list_notes" |
| **Hidden modes** | `all: true` silently turns it into a "list everything" tool | One job. Listing belongs to `list_notes` |
| **Output** | A raw KV dump, or the bare word `null` | An `outputSchema`, `structuredContent` and a short readable summary |
| **Not found** | `null`, which looks like success | `isError`, plus a hint: call `list_notes`, or try again if the note was just created |
| **Annotations** | None, so the client must assume it might change or delete data | `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true` |
| **KV failure** | The exception escapes the handler | Logged, and turned into "Try again in a moment" |

## How each flaw causes a wrong call

1. **The model picks the wrong tool, or no tool.** Suppose the user says "what did I write about Karachi Foods?". With `lookup`, the model has to guess whether "lookup" covers notes at all. With `get_note` and `list_notes` side by side, each description says when to use the other, so the model calls `list_notes`, finds the ID, then calls `get_note`.
2. **The model sends the wrong argument.** Nothing tells it that `q` must be a note ID, so it is likely to send `q: "Karachi Foods"`, the words the user actually said. The tool looks up the key `note:Karachi Foods`, gets `null` and returns it. The model may then tell the user the note doesn't exist. `get_note`'s schema rejects a title before any code runs, and the field's description says where a valid ID comes from.
3. **Hidden modes surprise the model.** `all` changes the tool's whole job, and nothing says so. The model may set it by accident and get every note, or never discover it. One tool per job makes each choice visible.
4. **Silent failure looks like success.** `null` isn't an error, so the model can't tell "not found" from "found but empty", and it has no next step. A recoverable `isError` with a hint turns a dead end into the next call.
5. **No hints means more friction.** Without `readOnlyHint`, a client may ask the user to approve every read, just in case it changes something.

## The rule I'm keeping

Name each tool for one job, using a verb and a noun. Describe what it does, what it returns, when to use it, and which tool to use instead. Make the schema strict enough that a wrong argument is rejected before it reaches the code.

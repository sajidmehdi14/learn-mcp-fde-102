# Step 03 notes

**Live MCP URL:** _(added after the deploy in prompt 6)_

The step 02 notes server, now offering the same notes three ways: as **tools** the model calls, as **resources** (`note://{id}`) the app or user attaches, and through one **prompt** (`summarize_notes`) the user picks.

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

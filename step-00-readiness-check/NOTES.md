# Step 00: Readiness check notes

**Done when:** my tools work, I know which of the seven checks I passed and what to read for the rest, and these notes are committed, tagged `step-00-done` and pushed to my fork.

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | v24.22.1 |
| npm | 11.19.1 |
| Git | 2.43.0 |
| Wrangler (`npx wrangler`) | 4.171.0 |

Working in the **Code** tab of Claude Desktop (Claude projects not set up yet).

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Pending: commit, tag and push this file in GitHub Desktop | |
| 2. The terminal | Yes. A variable set with `export` lives only in that shell process (and its children); a new terminal starts fresh from `~/.bashrc`. Lesson: my first test used `$STOCKROOM` instead of `$STOCKROOM_ENV`, so check names exactly | |
| 3. Reading TypeScript | Not yet. Didn't know Promises, `async`/`await`, or that Zod's `.int()` rejects 2.5 before `fetch` runs | To read: 13.6, 14.4, 14.5, 14.8 (then 13.3, 14.2, 14.9), then retake |
| 4. HTTP, JSON and APIs | Yes, with help on status codes. My `curl` got `403` (GitHub's 60-an-hour rate limit); `content-type` is `application/json`, `default_branch` is `main`, a missing repo gives `404` | |
| 5. SQL basics | Yes. Result `Karachi Foods \| 500`; `WHERE` filters before `GROUP BY`; `orders.customer_id` is a foreign key to `customers.id` | |
| 6. Keeping secrets safe | Yes. Local secrets in `.dev.vars`, production with `wrangler secret put`, and a leaked key is rotated first | |
| 7. Working with Claude | Yes. The `build-mcp-server` skill recommended a remote Streamable HTTP server without editing files, and I checked Claude's real access against my settings | |

## Setup to fix before Step 01

- The session ran in auto mode with no deny rules, so "never commit or push" was only an instruction, not a permission.
- `~/.aws` on this machine holds work and production AWS credentials, and `aws` is excluded from the sandbox. The bootcamp doesn't use AWS, so build somewhere those keys can't be reached, or at least deny `aws`, `git push` and `wrangler deploy`.

## Reflection

- **What I learned:** i learn to read typescript, call apis and terminal commands
- **What was hard, and how I got past it:** SQL , solved by reading carefully
- **What I will learn next on my own:** _(in my own words)_

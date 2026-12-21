# D1 migrations (sign-in database)

SQL files here are applied in name order by `cf d1 migrations apply`, which records each one in the `d1_migrations` table so it runs only once.

- `npm run db:migrate:local`: apply to the local copy used by `npm run dev` and the tests. Always do this first.
- `npm run db:migrate:remote`: apply to the real `learn-mcp-step-05-auth` database at Cloudflare. Note that `cf d1 migrations apply` writes to the **remote** database unless you add `--local` (Wrangler did the opposite).

The Better Auth schema is generated in prompt 4 with `npx auth generate`, once its plugins are chosen.

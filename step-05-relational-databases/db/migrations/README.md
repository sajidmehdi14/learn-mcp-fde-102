# Neon migrations

Numbered SQL files (`0001_name.sql`, `0002_name.sql`, ...) for the business database on Neon, applied once and in order by `scripts/migrate.ts`, which records each one in `public.schema_migrations` with a checksum.

- `npm run db:migrate:dev`: apply to the **dev** branch (`DATABASE_URL` in `.dev.vars`).
- `npm run db:migrate:step05`: apply to the **step-05** branch the deployed Worker uses (`DATABASE_URL` in `.env.step-05`).
- `npm test`: wipes the **test** branch (`TEST_DATABASE_URL` in `.env.test`) and applies every file from scratch.

Never edit a file that has been applied: the runner refuses to continue. Write a new migration instead.

The sign-in tables are separate: they live in D1 and their migrations are in `../../migrations/`.

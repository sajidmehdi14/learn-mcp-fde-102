import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type pg from "pg";

// A small migration runner for the Neon (Postgres) business database. Used by
// scripts/migrate.ts (npm run db:migrate:*) and by the tests' global setup, so the tests
// apply exactly what a real branch gets.
//
// The rules (book lesson 19.6):
//   - migrations are numbered SQL files in db/migrations/, applied once, in filename order;
//   - each one runs in its own transaction, so a failing file leaves nothing half-applied;
//   - public.schema_migrations records what ran, with a checksum of each file;
//   - an applied file may never change, and a new file may not slot in before an applied one.
//     To fix a mistake, write a new migration.

export type Migration = { version: string; file: string; sql: string; checksum: string };

const FILE_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

// Any fixed number works: it just makes two runs against the same database wait for each other.
const LOCK_ID = 5_405_200_105;

// Migrations need one real server session (the advisory lock and each BEGIN ... COMMIT must stay
// on the same connection), so they use Neon's direct connection, not the pooler. A pooled host
// is the direct host with "-pooler" added (ep-name-123-pooler.region...), so we remove it.
export function directConnectionString(url: string): string {
  const parsed = new URL(url);
  parsed.hostname = parsed.hostname.replace(/-pooler(?=\.)/, "");
  return parsed.toString();
}

export async function readMigrations(dir: string): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  const migrations: Migration[] = [];
  for (const file of files) {
    const match = FILE_NAME.exec(file);
    if (!match) throw new Error(`${file}: migration files are named like 0001_create_customers.sql`);
    const sql = await readFile(join(dir, file), "utf8");
    migrations.push({ version: match[1]!, file, sql, checksum: createHash("sha256").update(sql).digest("hex") });
  }
  const versions = migrations.map((m) => m.version);
  const duplicate = versions.find((v, i) => versions.indexOf(v) !== i);
  if (duplicate) throw new Error(`Two migration files share the number ${duplicate}`);
  return migrations;
}

// Applies every migration not yet recorded, and returns the files it applied.
export async function applyMigrations(db: pg.Client, migrations: Migration[], log: (line: string) => void = () => {}): Promise<string[]> {
  await db.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version    text PRIMARY KEY,
        file       text NOT NULL,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await db.query<{ version: string; file: string; checksum: string }>(
      "SELECT version, file, checksum FROM public.schema_migrations ORDER BY version",
    );

    // Check history before changing anything.
    const byVersion = new Map(migrations.map((m) => [m.version, m]));
    for (const applied of rows) {
      const file = byVersion.get(applied.version);
      if (!file) throw new Error(`${applied.file} was applied to this database but is missing from db/migrations/`);
      if (file.checksum !== applied.checksum) {
        throw new Error(`${file.file} was changed after it was applied. Put the fix in a new migration instead.`);
      }
    }
    const latest = rows.at(-1)?.version ?? "";
    const pending = migrations.filter((m) => !rows.some((r) => r.version === m.version));
    const early = pending.find((m) => m.version < latest);
    if (early) throw new Error(`${early.file} is numbered before ${latest}, which is already applied. Give it a higher number.`);

    const applied: string[] = [];
    for (const migration of pending) {
      await db.query("BEGIN");
      try {
        // No parameters, so pg sends the whole file at once and Postgres runs every statement in it.
        await db.query(migration.sql);
        await db.query("INSERT INTO public.schema_migrations (version, file, checksum) VALUES ($1, $2, $3)", [
          migration.version,
          migration.file,
          migration.checksum,
        ]);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw new Error(`${migration.file} failed and was rolled back: ${(error as Error).message}`);
      }
      log(`applied ${migration.file}`);
      applied.push(migration.file);
    }
    if (!applied.length) log("nothing to apply: the database is up to date");
    return applied;
  } finally {
    await db.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
  }
}

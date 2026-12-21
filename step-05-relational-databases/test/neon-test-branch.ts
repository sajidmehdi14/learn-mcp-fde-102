import pg from "pg";
import { directConnectionString } from "../scripts/migrations.ts";

// Owns the Neon branch the tests run against ("test", from TEST_DATABASE_URL in .env.test).
// Runs in Node, before the tests, from vitest.config.ts's global setup and from the migration
// runner's own tests.
//
// Safety lock: it only wipes a database that is empty or that carries the marker table it
// created itself. If TEST_DATABASE_URL ever points at dev or step-05 by mistake, those already
// hold tables and no marker, so it refuses and changes nothing.

export const MARKER = "public.test_branch_marker";

export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || url.includes("replace-with")) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Create .env.test with your Neon *test* branch's pooled connection string (see .dev.vars.example). The tests need a real Postgres, not a mock.",
    );
  }
  return url;
}

export async function connectToTestBranch(): Promise<pg.Client> {
  const db = new pg.Client({ connectionString: directConnectionString(testDatabaseUrl()), connectionTimeoutMillis: 10_000 });
  db.on("error", (error) => console.error(`test database connection error: ${error.message}`));
  await db.connect();
  return db;
}

// Drops everything our migrations create, so the next migration run starts from nothing.
export async function resetTestBranch(db: pg.Client): Promise<void> {
  const { rows: marker } = await db.query<{ exists: boolean }>("SELECT to_regclass($1) IS NOT NULL AS exists", [MARKER]);
  const { rows: tables } = await db.query<{ name: string }>(`
    SELECT table_schema || '.' || table_name AS name
    FROM information_schema.tables
    WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND table_schema || '.' || table_name <> $1`, [MARKER]);
  if (!marker[0]!.exists && tables.length) {
    throw new Error(
      `Refusing to reset this database: it has tables (${tables.slice(0, 3).map((t) => t.name).join(", ")}…) but no ${MARKER}, so it isn't the test branch. Check TEST_DATABASE_URL in .env.test.`,
    );
  }

  const { rows: schemas } = await db.query<{ name: string }>(`
    SELECT nspname AS name FROM pg_namespace
    WHERE nspname NOT IN ('public', 'information_schema') AND nspname NOT LIKE 'pg\\_%'
      AND nspowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)`);
  for (const { name } of schemas) await db.query(`DROP SCHEMA ${pg.escapeIdentifier(name)} CASCADE`);
  const { rows: publicTables } = await db.query<{ name: string }>(
    "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'test_branch_marker'",
  );
  for (const { name } of publicTables) await db.query(`DROP TABLE IF EXISTS public.${pg.escapeIdentifier(name)} CASCADE`);
  await db.query(`CREATE TABLE IF NOT EXISTS ${MARKER} (note text NOT NULL DEFAULT 'This branch is wiped by every test run.')`);
}

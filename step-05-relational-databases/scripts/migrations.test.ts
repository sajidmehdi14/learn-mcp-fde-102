import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type pg from "pg";
import { connectToTestBranch, resetTestBranch } from "../test/neon-test-branch.ts";
import { applyMigrations, directConnectionString, readMigrations } from "./migrations.ts";

// The migration runner's own rules, tested on the real Neon test branch with throwaway
// migrations. Runs in Node (node --test), after vitest, because it reads files from disk.

let db: pg.Client;
let dir: string;

async function migrationFiles(files: Record<string, string>) {
  await rm(dir, { recursive: true, force: true });
  dir = await mkdtemp(join(tmpdir(), "migrations-"));
  for (const [name, sql] of Object.entries(files)) await writeFile(join(dir, name), sql);
  return readMigrations(dir);
}

const ONE = "CREATE TABLE runner_test_a (id int PRIMARY KEY);";
const TWO = "INSERT INTO runner_test_a VALUES (1);";

describe("migration runner", () => {
  before(async () => {
    db = await connectToTestBranch();
    dir = await mkdtemp(join(tmpdir(), "migrations-"));
  });
  beforeEach(() => resetTestBranch(db));
  after(async () => {
    await resetTestBranch(db); // leave the branch clean; the next vitest run migrates it again
    await db.end();
    await rm(dir, { recursive: true, force: true });
  });

  it("applies files in order, once", async () => {
    const migrations = await migrationFiles({ "0002_insert.sql": TWO, "0001_create.sql": ONE });
    assert.deepEqual(await applyMigrations(db, migrations), ["0001_create.sql", "0002_insert.sql"]);
    assert.deepEqual(await applyMigrations(db, migrations), []);
    const { rows } = await db.query("SELECT count(*)::int AS n FROM runner_test_a");
    assert.equal(rows[0].n, 1);
  });

  it("rolls back a failing file completely and records nothing for it", async () => {
    const migrations = await migrationFiles({
      "0001_create.sql": ONE,
      "0002_half.sql": "CREATE TABLE runner_test_b (id int); SELECT * FROM no_such_table;",
    });
    await assert.rejects(applyMigrations(db, migrations), /0002_half.sql failed and was rolled back/);
    const { rows } = await db.query("SELECT to_regclass('runner_test_b') AS t, (SELECT count(*)::int FROM public.schema_migrations) AS n");
    assert.equal(rows[0].t, null);
    assert.equal(rows[0].n, 1);
  });

  it("refuses to run when an applied file was edited", async () => {
    await applyMigrations(db, await migrationFiles({ "0001_create.sql": ONE }));
    const edited = await migrationFiles({ "0001_create.sql": ONE.replace("int", "bigint") });
    await assert.rejects(applyMigrations(db, edited), /changed after it was applied/);
  });

  it("refuses a new file numbered before one already applied", async () => {
    await applyMigrations(db, await migrationFiles({ "0001_create.sql": ONE, "0003_insert.sql": TWO }));
    const late = await migrationFiles({ "0001_create.sql": ONE, "0002_late.sql": "SELECT 1;", "0003_insert.sql": TWO });
    await assert.rejects(applyMigrations(db, late), /numbered before 0003/);
  });

  it("refuses badly named files", async () => {
    await assert.rejects(migrationFiles({ "create.sql": ONE }), /named like 0001_/);
  });
});

describe("directConnectionString", () => {
  it("turns Neon's pooled host into the direct host and keeps everything else", () => {
    const pooled = "postgresql://role:secret@ep-cool-name-123-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require";
    assert.equal(directConnectionString(pooled), "postgresql://role:secret@ep-cool-name-123.us-east-2.aws.neon.tech/neondb?sslmode=require");
  });
});

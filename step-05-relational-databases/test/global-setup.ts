import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyMigrations, readMigrations } from "../scripts/migrations.ts";
import { connectToTestBranch, resetTestBranch } from "./neon-test-branch.ts";

// Runs once, in Node, before any test: wipes the Neon test branch and applies every migration
// in db/migrations/ from scratch with the real runner. So every test run also proves the
// migrations work on a fresh database (a submission checklist item).
export default async function setup() {
  const db = await connectToTestBranch();
  try {
    await resetTestBranch(db);
    await applyMigrations(db, await readMigrations(join(dirname(fileURLToPath(import.meta.url)), "../db/migrations")));
  } finally {
    await db.end();
  }
}

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { applyMigrations, directConnectionString, readMigrations } from "./migrations.ts";

// Applies db/migrations/ to the Neon branch named by DATABASE_URL. Run through npm, which picks
// the env file and so the branch:
//   npm run db:migrate:dev     → .dev.vars     (the dev branch, for experiments)
//   npm run db:migrate:step05  → .env.step-05  (the step-05 branch the deployed Worker uses)
// It never prints the connection string, only the host, so you can see which branch it hit.

const url = process.env.DATABASE_URL;
if (!url || url.includes("replace-with")) {
  console.error("DATABASE_URL is not set. Paste the branch's connection string into the env file this script reads (see .dev.vars.example).");
  process.exit(1);
}

const dir = join(dirname(fileURLToPath(import.meta.url)), "../db/migrations");
const db = new pg.Client({ connectionString: directConnectionString(url), connectionTimeoutMillis: 10_000 });
db.on("error", (error) => console.error(`connection error: ${error.message}`));

try {
  await db.connect();
  const { rows } = await db.query<{ database: string }>("SELECT current_database() AS database");
  console.log(`migrating database "${rows[0]!.database}" on ${new URL(directConnectionString(url)).hostname}`);
  await applyMigrations(db, await readMigrations(dir), (line) => console.log(line));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}

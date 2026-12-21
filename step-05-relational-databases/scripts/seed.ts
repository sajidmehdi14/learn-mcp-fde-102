import pg from "pg";
import { copyDemoCompany } from "../db/seed.ts";
import { directConnectionString } from "./migrations.ts";

// Copies the demo company's sales into your own company, so your signed-in account has data.
//   npm run db:seed:dev    -- --org <your company ID>   (the dev branch, .dev.vars)
//   npm run db:seed:step05 -- --org <your company ID>   (the step-05 branch, .env.step-05)
// Your company ID is the "organization" row's id in the D1 sign-in database; it's created the
// first time you sign up on the server. Running it twice changes nothing the second time.

const url = process.env.DATABASE_URL;
const at = process.argv.indexOf("--org");
const orgId = at > 0 ? process.argv[at + 1] : undefined;
if (!url || url.includes("replace-with")) {
  console.error("DATABASE_URL is not set in the env file this script reads (see .dev.vars.example).");
  process.exit(1);
}
if (!orgId) {
  console.error("Usage: npm run db:seed:<branch> -- --org <company ID>");
  process.exit(1);
}

const db = new pg.Client({ connectionString: directConnectionString(url), connectionTimeoutMillis: 10_000 });
db.on("error", (error) => console.error(`connection error: ${error.message}`));
try {
  await db.connect();
  console.log(`seeding company ${orgId} on ${new URL(directConnectionString(url)).hostname}`);
  console.log("rows added:", await copyDemoCompany(db, orgId));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}

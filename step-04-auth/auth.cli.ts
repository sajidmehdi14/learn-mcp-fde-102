import { DatabaseSync } from "node:sqlite";
import { buildAuth } from "./src/auth-config.ts";
import { fetchClientMetadataResource } from "./src/cimd-fetch.ts";

// Used only by "npx auth generate --config auth.cli.ts" to write the D1 schema. Better
// Auth's SQL generator inspects a live database, and D1 can only be reached from a Worker,
// so this gives the same config an empty in-memory SQLite database (D1 is SQLite too).
// The secret and URL are placeholders: no tokens are made here.
export const auth = buildAuth({
  database: new DatabaseSync(":memory:"),
  secret: "schema-generation-only-not-a-real-secret",
  baseURL: "http://localhost:5173",
  fetchClientMetadataResource,
});

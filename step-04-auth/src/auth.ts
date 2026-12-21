import { env } from "cloudflare:workers";
import { buildAuth } from "./auth-config.js";
import { fetchClientMetadataResource } from "./cimd-fetch.js";

// The Worker's Better Auth instance: the shared config (auth-config.ts) with the D1
// database and this deployment's secret and URL. Locally these come from .dev.vars;
// deployed, BETTER_AUTH_URL is set in cloudflare.config.ts and BETTER_AUTH_SECRET with
// "npx cf workers secrets update BETTER_AUTH_SECRET".
export const auth = buildAuth({
  database: env.DB,
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  fetchClientMetadataResource,
});

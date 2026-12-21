import { bindings, defineConfig } from "cf/config";

// Where this server lives. Local development ("npm run dev") and the tests run on
// localhost; a deploy (any other mode) uses the workers.dev address.
const LOCAL_URL = "http://localhost:5173";
const DEPLOYED_URL = "https://learn-mcp-step-05.sajidmehdi14.workers.dev";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-05",
		compatibilityDate: "2026-12-21",
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
		},
		env: {
			// TEMPORARY: still step 04's notes namespace (learn-mcp-step-04-notes), copied with the
			// code. Prompt 2 of step 05 replaces the KV notes with Neon and removes this binding.
			// Don't deploy step 05 while it is here, or the two steps would share notes.
			// Local dev and tests use a simulated KV, so they never touch this namespace.
			NOTES: bindings.kv({ id: "4a77b738737d4de98ff0ccb7a74ce959" }),
			// The sign-in database: users, sessions, companies, memberships and OAuth records,
			// for Better Auth. Auth data only; business data goes to Neon from step 5.
			// The learn-mcp-step-05-auth database, created with "npx cf d1 create".
			// Its ID is not a secret. Local dev and tests use a local copy (see migrations/).
			DB: bindings.d1({ id: "ed3198e0-302f-47fd-9f01-a162de0b0f5f" }),
			// This server's own origin, used as the OAuth issuer and to build the MCP resource
			// URL that access tokens are bound to.
			BETTER_AUTH_URL: bindings.text(mode === "development" || mode === "test" ? LOCAL_URL : DEPLOYED_URL),
			// Signs sessions and OAuth state. Set with "npx cf workers secrets update
			// BETTER_AUTH_SECRET" (run by you, in your own terminal); locally from .dev.vars.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Neon's pooled connection string for this step's branch (step-05 when deployed, dev
			// locally, test in the tests). Set with "npx cf workers secrets update DATABASE_URL",
			// run by you, in your own terminal. Step 6 replaces it with Hyperdrive.
			DATABASE_URL: bindings.secret(),
		},
	},
}));

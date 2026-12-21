import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-21",
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
		},
		env: {
			// The notes store: the learn-mcp-step-04-notes namespace, created with
			// "npx cf kv namespaces create". The ID is not a secret. Local dev and tests
			// use a simulated KV, so they never touch this namespace.
			NOTES: bindings.kv({ id: "4a77b738737d4de98ff0ccb7a74ce959" }),
			// The sign-in database: users, sessions, companies, memberships and OAuth records,
			// for Better Auth. Auth data only; business data goes to Neon from step 5.
			// The learn-mcp-step-04-auth database, created with "npx cf d1 create".
			// Its ID is not a secret. Local dev and tests use a local copy (see migrations/).
			DB: bindings.d1({ id: "24c59863-dc8d-4e45-8cbe-dc43f6fbbdac" }),
		},
	},
});

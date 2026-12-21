import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-02",
		compatibilityDate: "2026-12-21",
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
		},
		env: {
			// The notes store: the learn-mcp-step-02-notes namespace, created with
			// "npx cf kv namespaces create". The ID is not a secret. Local dev and tests
			// use a simulated KV, so they never touch this namespace.
			NOTES: bindings.kv({ id: "652bcd0d2c0447dba71941cbe58e878d" }),
		},
	},
});

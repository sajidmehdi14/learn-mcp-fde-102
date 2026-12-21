import { defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-02",
		compatibilityDate: "2026-12-21",
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
		},
	},
});

import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime, reading the same cloudflare.config.ts as deploys.
export default defineConfig({
  plugins: [cloudflareTest({ config: true })],
});

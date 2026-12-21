import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime, reading the same cloudflare.config.ts as deploys.
// The tests get their own simulated D1 database: the migrations are read here, in Node, and
// applied inside the runtime by test/apply-migrations.ts before the tests run.
export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          // A fixed, fake secret, so tests never need your private .dev.vars.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-0123456789",
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    // Each sign-in hashes a password (deliberately slow), and the isolation tests run several
    // sign-ins per test while other files run in parallel, so the 5 s default is too tight.
    testTimeout: 20_000,
  },
}));

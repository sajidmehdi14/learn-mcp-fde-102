import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

// The Neon test branch's connection string (TEST_DATABASE_URL), from the git-ignored .env.test.
// test/global-setup.ts explains what happens when it's missing.
if (existsSync(".env.test")) process.loadEnvFile(".env.test");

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
          // The Worker code under test reaches Neon through DATABASE_URL, as it does deployed,
          // but here it points at the test branch, which the global setup resets every run.
          DATABASE_URL: process.env.TEST_DATABASE_URL ?? "",
        },
      },
    }),
  ],
  test: {
    // Only test/ runs in the Workers runtime; scripts/*.test.ts run in Node (node --test).
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
    // Resets the Neon test branch and applies db/migrations/ once, before any test file runs.
    globalSetup: ["./test/global-setup.ts"],
    // Each sign-in hashes a password (deliberately slow), and the isolation tests run several
    // sign-ins per test while other files run in parallel, so the 5 s default is too tight.
    testTimeout: 20_000,
  },
}));

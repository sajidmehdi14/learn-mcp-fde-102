import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// cf builds the Worker with Vite. The Cloudflare plugin (2.0) reads cloudflare.config.ts,
// so the Worker is described in one place for dev, build, deploy and tests.
export default defineConfig({
  plugins: [cloudflare()],
});

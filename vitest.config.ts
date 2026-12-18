import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Tests run under Node, which has no Workers runtime module (worker/index.ts re-exports the FeedbackBridge).
  resolve: { alias: { "cloudflare:workers": resolve(import.meta.dirname, "demo/cloudflareWorkers.ts") } },
  test: {
    // Explicit so a run from the main checkout doesn't also pick up tests in .claude/worktrees.
    include: ["src/**/*.test.ts", "worker/**/*.test.ts", "scripts/**/*.test.mjs"],
  },
});

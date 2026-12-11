import { defineConfig } from "vitest/config";

// Workspace packages run from source, as they do in the Worker's bundle. Tests run as server code, so the condition goes in `ssr` too.
export default defineConfig({
  resolve: { conditions: ["@sylo/source"] },
  ssr: { resolve: { conditions: ["@sylo/source"] } },
  test: {
    name: "loop (node)",
    environment: "node",
    globalSetup: ["../../tools/src/test-tmp/global-setup.ts"],
    include: ["src/**/*.test.ts"],
  },
});

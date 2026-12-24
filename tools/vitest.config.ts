import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // about-guide.test.ts loads the app's release.ts, which reaches react-native-mmkv (the store-build check); Node cannot parse react-native, so it gets the app tests' stand-in.
  resolve: { alias: { "react-native-mmkv": fileURLToPath(new URL("../apps/app/test-support/mmkv-in-memory.ts", import.meta.url)) } },
  // Tests run workspace packages from source; the other three are Vite's server defaults, which this list replaces.
  ssr: { resolve: { conditions: ["@sylo/source", "module", "node", "development|production"] } },
  // Many of these tests spawn git, shell and node; on a loaded runner the 5 s default timed out 16 of them at once, and a hook that makes signing keys passed
  // its 10 s default.
  test: {
    name: "tools (node)",
    environment: "node",
    globalSetup: ["src/test-tmp/global-setup.ts"],
    include: ["src/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});

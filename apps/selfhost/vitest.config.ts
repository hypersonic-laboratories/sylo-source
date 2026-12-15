import { configDefaults, defineConfig } from "vitest/config";

// The server image's tests run in Node, with no Docker: the variables and their mapping, the configurations it writes, the supervisor's rules.
export default defineConfig({
  // Workspace packages run from source; the other three are Vite's server defaults, which this list replaces.
  ssr: { resolve: { conditions: ["@sylo/source", "module", "node", "development|production"] } },
  test: {
    name: "selfhost (node)",
    environment: "node",
    globalSetup: ["../../tools/src/test-tmp/global-setup.ts"],
    include: ["src/**/*.test.ts"],
    // The Docker trials drive Docker and the terminal client by hand, and are no test of this project.
    exclude: [...configDefaults.exclude, "../selfhost/src/trials.ts"],
  },
});

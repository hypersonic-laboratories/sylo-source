import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { linguiMacro } from "../app/test-support/lingui-macro.ts";

export default defineConfig({
  // The pairing code it shares with the app writes its words with the translation macros, which Babel reads first as the app's own tests do.
  plugins: [linguiMacro()],
  // The macros' output names the app's translation runtime by its `@/` address.
  resolve: { alias: [{ find: /^@\/i18n$/, replacement: fileURLToPath(new URL("../app/src/i18n/index.ts", import.meta.url)) }] },
  // Tests run workspace packages from source; the other three are Vite's server defaults, which this list replaces.
  ssr: { resolve: { conditions: ["@sylo/source", "module", "node", "development|production"] } },
  test: {
    name: "extension (node)",
    environment: "node",
    globalSetup: ["../../tools/src/test-tmp/global-setup.ts"],
    include: ["test/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "test/workerd/**"],
  },
});

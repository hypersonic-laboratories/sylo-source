import { defineConfig } from "vitest/config";

// Each project runs in its own runtime: Workers code in workerd, everything else in Node.
export default defineConfig({
  test: {
    projects: [
      "apps/api",
      "apps/app",
      "apps/browser",
      "apps/edge",
      "apps/extension",
      "apps/home",
      "apps/hub",
      "apps/keyrelease",
      "apps/keys",
      "apps/link",
      "apps/selfhost",
      "crypto/mobile",
      "packages/bundle",
      "packages/call",
      "packages/cli",
      "packages/connectors",
      "packages/diagnostics",
      "packages/domain",
      "packages/loop",
      "packages/mepedia",
      "packages/protocol",
      "packages/slack",
      "packages/vectors",
      "tools",
      "tools/chat",
    ],
  },
});

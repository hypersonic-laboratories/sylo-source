// biome-ignore-all lint: a test rig file, not product code
// Node's loader hook for the Locked run's phone, beside apps/extension/test/real-edge/hooks.mjs: the app's own `@/` alias (tsconfig paths, which Metro and Vitest read and Node does not)
// answered the way the app's bundler answers it, from apps/app/src, with the extension its files have.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = fileURLToPath(new URL("../../app/src/", import.meta.url));
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/") && context.parentURL?.includes("/apps/app/src/")) {
      const base = `${SRC}${specifier.slice(2)}`;
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
        if (/\.[cm]?[jt]sx?$/.test(candidate) && existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

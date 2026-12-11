/**
 * Vitest's twin of babel.config.js's macro plugin: a source file that imports a Lingui macro (t, msg, plural) goes through Babel once, as Metro does in the bundle.
 * Vite reads TypeScript itself, so Babel only parses it and keeps its syntax as it is.
 */
import { transformSync } from "@babel/core";
import linguiMacroPlugin from "@lingui/babel-plugin-lingui-macro";

/** The macro plugin's own defaults, handed over so it never looks for lingui.config.ts from the folder the tests run in (CI runs every project from the repo root). The plugin is passed itself, not its name: Babel looks a name up from that root, where this package's dependencies are not. */
const LINGUI_CONFIG = {
  macro: { corePackage: ["@lingui/macro", "@lingui/core/macro"], jsxPackage: ["@lingui/macro", "@lingui/react/macro"] },
  // biome-ignore lint/style/useNamingConvention: the plugin names the runtime component by its name, Trans
  runtimeConfigModule: { i18n: ["@/i18n", "i18n"], useLingui: ["@lingui/react", "useLingui"], Trans: ["@lingui/react", "Trans"] },
};

export function linguiMacro() {
  return {
    name: "sylo:lingui-macro",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      if (!/\.[cm]?[jt]sx?$/.test(id) || id.includes("/node_modules/") || !/@lingui\/(core|react)\/macro/.test(code)) {
        return null;
      }
      const out = transformSync(code, {
        filename: id,
        babelrc: false,
        configFile: false,
        sourceMaps: true,
        parserOpts: { plugins: ["typescript", "jsx"] },
        plugins: [[linguiMacroPlugin, { linguiConfig: LINGUI_CONFIG }]],
      });
      return out?.code ? { code: out.code, map: out.map ?? null } : null;
    },
  };
}

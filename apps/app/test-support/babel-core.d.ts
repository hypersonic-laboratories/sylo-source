// The one call the tests make of Babel (test-support/lingui-macro.ts, src/i18n/i18n.test.ts); @babel/core carries no types of its own.
declare module "@babel/core" {
  export function transformSync(
    code: string,
    options: {
      filename: string;
      babelrc: boolean;
      configFile: boolean;
      sourceMaps?: boolean;
      parserOpts: { plugins: string[] };
      plugins: (string | [string | object, object])[];
    },
  ): { code?: string | null; map?: object | null } | null;
}

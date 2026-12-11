// biome-ignore-all lint/security/noSecrets: screen copy as fixtures, which only looks random to the check.
import { describe, expect, it } from "vitest";

// @ts-expect-error the codemod is a plain .mjs script
import { transform } from "./i18n-codemod.mjs";

const run = (source: string) => transform(source, "Screen.tsx") as { code: string; changed: boolean; report: { line: number; kind: string; text: string }[] };

describe("i18n codemod", () => {
  it("wraps JSX text in Trans, keeping the {names} and inline emphasis in the sentence, and adds the import", () => {
    const { code } = run(`import { View } from "react-native";
export function Greeting({ name }: { name: string }) {
  return (
    <View>
      <Text>
        Hello {name}, <Bold>welcome</Bold> back.
      </Text>
      <Text>12:30</Text>
    </View>
  );
}
`);
    expect(code).toContain("<Trans>Hello {name}, <Bold>welcome</Bold> back.</Trans>");
    expect(code).toContain("<Text>12:30</Text>");
    expect(code).toContain('import { Trans } from "@lingui/react/macro";');
    expect(code).not.toContain("useLanguageUpdates");
  });

  it("wraps the word props with t, in a conditional's branches too, and adds the imports and useLanguageUpdates", () => {
    const { code, report } = run(`import { Row } from "@/ui";
export function Screen({ on }: { on: boolean }) {
  return (
    <>
      <Row title="Appearance" detail={on ? "On" : "Off"} accessibilityHint="Opens the country list" testID="row" />
      <Input placeholder={\`Name\`} label={\`Hi \${on}\`} />
    </>
  );
}
`);
    expect(code).toContain("title={t`Appearance`}");
    expect(code).toContain("detail={on ? t`On` : t`Off`}");
    expect(code).toContain("accessibilityHint={t`Opens the country list`}");
    expect(code).toContain('testID="row"');
    expect(code).toContain("placeholder={t`Name`}");
    expect(code).toContain('import { t } from "@lingui/core/macro";');
    expect(code).toContain('import { useLanguageUpdates } from "@/i18n/Provider";');
    expect(code).toMatch(/export function Screen\(\{ on \}: \{ on: boolean \}\) \{\n {2}useLanguageUpdates\(\);/);
    expect(report.map((r) => r.kind)).toEqual(["template"]);
  });

  it("reports and leaves alone module-level words, template strings, expressions in a sentence and strings the file compares", () => {
    const source = `const TABS = [{ id: "a", label: "Home" }];
export function Screen({ size, n }: { size: string; n: number }) {
  const big = size === "Large";
  return (
    <>
      <Row title="Large" />
      <Text>You have {count(n)} items</Text>
    </>
  );
}
`;
    const { code, changed, report } = run(source);
    expect(changed).toBe(false);
    expect(code).toBe(source);
    expect(report.map((r) => r.kind).sort()).toEqual(["compared", "constant", "template"]);
    expect(report.find((r) => r.kind === "constant")?.line).toBe(1);
  });

  it("adds to an existing import instead of a second one, and is a no-op on an already translated file", () => {
    const { code } = run(`import { plural } from "@lingui/core/macro";
export function Screen() {
  return <Row title="Settings" />;
}
`);
    expect(code).toContain('import { plural, t } from "@lingui/core/macro";');
    const done = run(`import { Trans } from "@lingui/react/macro";
export const A = () => <Text><Trans>Hello</Trans></Text>;
`);
    expect(done.changed).toBe(false);
  });

  it("reports t used outside a named component", () => {
    const { report } = run(`export function rows() {
  return [{ title: "Soon" }];
}
`);
    expect(report.map((r) => r.kind)).toEqual(["outside"]);
  });
});

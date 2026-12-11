import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("the Vault's rows, from the owner's check of the honest copy (owner-clipboard, 2026-11-04)", () => {
  const parts = read("./parts.tsx");

  it("names each Copy button for the word it shows, and does not announce the refusal itself (the copy does)", () => {
    expect(parts).toContain("accessibilityLabel={copyName(secret.copyPhase,");
    expect(parts).toContain("accessibilityLabel={copyName(shownCode.copyPhase,");
    expect(parts).not.toMatch(/accessibilityLabel=\{`Copy /u);
    expect(parts).not.toContain("announce(TAP_TO_COPY)");
  });

  it("never breaks a site or an account inside a word: one line, an ellipsis, and Show and Remove under the site from large text on", () => {
    expect(parts.match(/<Text variant="body" wholeWords numberOfLines=\{1\}>/gu)?.length).toBe(2);
    // the authenticator row's account line is one line; a login row's account and how it signs in ("Password, authenticator code") may take two, still whole words
    expect(parts.match(/<Text variant="footnote" color="secondary" wholeWords numberOfLines=\{1\} style=\{styles\.tabular\}>/gu)?.length).toBe(1);
    expect(parts.match(/<Text variant="footnote" color="secondary" wholeWords numberOfLines=\{2\} style=\{styles\.tabular\}>/gu)?.length).toBe(1);
    expect(parts).toContain("const stacked = fontScale >= STACK_AT;");
    // by `width`, never by a `flexBasis` that changes (react/react-native#59741: Android keeps the first one); code-row.render.test.ts renders it at 1.0 and 1.6
    expect(read("./CodeTop.tsx")).toContain('actionsStacked: { width: "100%"');
  });
});

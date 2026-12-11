// The prompt names sylo remote search, and the remote namespace's own help page names rename, archive and delete (sylo remote mark): the model reads
// that page before it runs a remote action it hasn't used, so the prompt doesn't say it again.
import { syloCommandLine } from "@sylo/cli/catalog";
import { help } from "@sylo/cli/help";
import { describe, expect, it } from "vitest";
import { CONVERSATION_TEXT } from "./prompt-text.ts";

describe("the coding session line and the remote help page", () => {
  it("names sylo remote search in the prompt, and sylo help remote lists mark for archiving, deleting and renaming", () => {
    expect(CONVERSATION_TEXT).toContain("sylo remote search");
    const line = syloCommandLine({ testActions: true, hands: true, apps: ["remote"], sandbox: true, ledger: true });
    const page = help(line.catalog, ["remote"], line.manualsFirst);
    expect(page.ok).toBe(true);
    expect(page.ok ? page.text : "").toMatch(/\bmark\b[^\n]*Archive, unarchive, delete or rename a coding session\./u);
  });
});

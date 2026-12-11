import { describe, expect, it } from "vitest";
import { ALL_COMMAND_CAPS, browserCommandLine, syloCommandLine } from "./namespaces/catalog.ts";

const labMain = { testActions: false, hands: true, apps: ["remote"], ledger: true, chats: true, caps: ALL_COMMAND_CAPS } as const;
const keys = (line: ReturnType<typeof browserCommandLine>): Set<string> =>
  new Set(line.catalog.actions.map((action) => `${action.namespace} ${action.action}`));

describe("a browser task's line in a mode with no gates", () => {
  const main = syloCommandLine(labMain);
  const inBrowser = syloCommandLine({ ...labMain, inBrowser: true });

  it("has every command the main line has, and `sylo browser` besides, so no namespace the conversation gains can be missing from it", () => {
    const [mainKeys, browserKeys] = [main, inBrowser].map((line) => [...keys(line)].filter((key) => !key.startsWith("browser ")));
    expect(browserKeys).toEqual(mainKeys);
    expect(keys(inBrowser).has("task start")).toBe(true);
    expect(keys(inBrowser).has("browser open")).toBe(true);
    expect(keys(main).has("browser open")).toBe(false);
  });

  it("holds the mail, calendar and connected-app commands, the custom connectors' `app add` and the chats' `chat send`", () => {
    for (const key of ["mail search", "mail read", "calendar list", "app search", "app add", "chat send", "files list"]) {
      expect(keys(inBrowser).has(key), key).toBe(true);
    }
  });

  it("leaves the default mode's browser task as it was: no mail, no app, no chat", () => {
    const narrow = browserCommandLine();
    for (const namespace of ["mail", "calendar", "app", "chat", "files"]) {
      expect(narrow.catalog.namespaces.map((each) => each.name)).not.toContain(namespace);
    }
  });
});

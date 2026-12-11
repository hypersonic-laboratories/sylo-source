// The connected apps a turn's line names, read from the records held without keys.
import { APP_TOOLS } from "@sylo/cli/app";
import type { ConnectorEntry } from "@sylo/connectors/entry";
import { CONNECTORS, GMAIL_CONNECTOR } from "@sylo/connectors/providers";
import { describe, expect, it } from "vitest";
import { appsHeld, connectorsOn, mailboxHeld } from "./connectors.ts";
import type { HeldApp, HeldRecord } from "./store.ts";

const app = (connector: string, more: Partial<HeldApp> = {}): HeldApp => ({ connector, backend: "native", lapsed: false, ...more });
const held = (id: string, of?: HeldApp): HeldRecord => ({ id, version: 1, envelope: new Uint8Array([1]), pending: false, app: of });
const deleted = (id: string): HeldRecord => ({ id, version: 2, envelope: undefined, pending: true, app: undefined });
const only = (on: readonly string[]) => ({ backend: (entry: ConnectorEntry) => (on.includes(entry.id) ? ("native" as const) : ("off" as const)) });

describe("the apps the records held are", () => {
  it("are each connector a live connection is of, once each, in the table's order, whichever its backend", () => {
    const records = [
      held("c-1", app("notion", { backend: "composio" })),
      held("c-2", app("gmail")),
      held("c-3", app("gmail", { backend: "composio" })),
      held("c-4", app("github", { backend: "composio" })),
    ];
    expect(appsHeld(records)).toEqual(["Gmail", "Notion", "GitHub"]);
    expect(appsHeld([...records, deleted("c-5")])).toEqual(["Gmail", "Notion", "GitHub"]);
    expect(appsHeld([])).toEqual([]);
    expect(appsHeld([deleted("c-1")])).toEqual([]);
  });

  it("leave out a lapsed connection, a connector this edge doesn't connect, and one the table doesn't know", () => {
    expect(appsHeld([held("c-1", app("gmail", { lapsed: true })), held("c-2", app("notion"))])).toEqual(["Notion"]);
    expect(appsHeld([held("c-1", app("gmail")), held("c-2", app("notion"))], connectorsOn(only(["gmail"])))).toEqual(["Gmail"]);
    expect(appsHeld([held("c-1", app("example-gone"))])).toEqual([]);
  });

  it("name the one app for an envelope kept before apps were while only one connector is on, and none for it once more are", () => {
    expect([...CONNECTORS.keys()]).toEqual([
      "gmail",
      "google-calendar",
      "outlook",
      "notion",
      "todoist",
      "github",
      "google-drive",
      "google-docs",
      "google-sheets",
      "google-tasks",
      "onedrive",
      "dropbox",
      "slack",
    ]);
    const gmail = new Map([["gmail", GMAIL_CONNECTOR]]);
    expect(appsHeld([held("c-1")], gmail)).toEqual(["Gmail"]);
    expect(appsHeld([held("c-1"), held("c-2")], gmail)).toEqual(["Gmail"]);
    expect(appsHeld([held("c-1")], connectorsOn(only(["gmail"])))).toEqual(["Gmail"]);
    expect(appsHeld([held("c-1")], connectorsOn(only(["gmail", "outlook"])))).toEqual([]);
    expect(appsHeld([held("c-1")])).toEqual([]);
    // The ones already named still are beside it.
    expect(appsHeld([held("c-1"), held("c-2", app("outlook"))], connectorsOn(only(["gmail", "outlook"])))).toEqual(["Outlook"]);
  });
});

describe("the names the apps held are given", () => {
  // The line naming each connected app's tools (`appToolsLines` in @sylo/loop) finds an app's tools by the name given here: one renamed on
  // only one side would drop its tools from the line without a word.
  it("are the names the apps' tools go by, for every app with tools", () => {
    for (const set of APP_TOOLS) {
      expect(CONNECTORS.get(set.app)?.name, set.app).toBe(set.name);
    }
  });
});

describe("a mailbox the emailed code's look can read", () => {
  it("is held for a live connection of any connector serving mail, Gmail's or Outlook's, or a record whose app isn't known yet", () => {
    expect(mailboxHeld([held("c-1", app("gmail"))])).toBe(true);
    expect(mailboxHeld([held("c-1", app("outlook", { backend: "composio" }))])).toBe(true);
    expect(mailboxHeld([held("c-1")])).toBe(true);
  });

  it("is not held for another app's connection, a lapsed one, or a deletion", () => {
    expect(mailboxHeld([held("c-1", app("notion")), held("c-2", app("google-calendar"))])).toBe(false);
    expect(mailboxHeld([held("c-1", app("outlook", { lapsed: true }))])).toBe(false);
    expect(mailboxHeld([deleted("c-1")])).toBe(false);
    expect(mailboxHeld([])).toBe(false);
  });
});

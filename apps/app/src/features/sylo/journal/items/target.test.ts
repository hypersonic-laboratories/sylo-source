// Where an item's record leads: each source to its own place, none guessed from words.
import { describe, expect, it } from "vitest";

import { targetOf } from "./target";

describe("an item's record", () => {
  it("opens a task by its run", () => {
    expect(targetOf({ source: { app: "tasks", by: "person", run: "r12" } })).toMatchObject({ kind: "href", href: "/task/r12" });
    expect(targetOf({ source: { app: "tasks", by: "person" } })).toBeUndefined();
  });

  it("opens a Remote session by its run, else its session", () => {
    expect(targetOf({ source: { app: "remote", by: "app", computer: "mac", session: "s4" } })).toMatchObject({ href: "/code/s4" });
    expect(targetOf({ source: { app: "remote", by: "app", run: "r9", session: "s4" } })).toMatchObject({ href: "/code/r9" });
  });

  it("opens the message a chat turn answers, but not a side chat's", () => {
    expect(targetOf({ source: { app: "chat", by: "person", seq: 41 } })).toEqual({ kind: "message", seq: 41, label: "Open this in the chat" });
    expect(targetOf({})).toBeUndefined();
    expect(targetOf({ source: { app: "chat", by: "person", seq: 41, thread: "t1" } })).toBeUndefined();
  });

  it("opens a routine and a hub app, and leaves an import or a call to speak for itself", () => {
    expect(targetOf({ source: { app: "routine", by: "sylo", routine: "heads-up" } })).toMatchObject({ href: "/routine/heads-up" });
    expect(targetOf({ source: { app: "a-expenses", by: "app" } })).toMatchObject({ href: "/hub" });
    expect(targetOf({ source: { app: "import", by: "person" } })).toBeUndefined();
    expect(targetOf({ source: { app: "call", by: "person" } })).toBeUndefined();
  });

  it("opens a hub app's own page when the catalogue knows the app, and the Hub when it does not", () => {
    const pages = (app: string) => (app === "a-expenses" ? "expense-tracker" : undefined);
    expect(targetOf({ source: { app: "a-expenses", by: "app" } }, pages)).toEqual({
      kind: "href",
      href: "/hub/page?id=expense-tracker",
      label: "Open the app",
    });
    expect(targetOf({ source: { app: "a-trips", by: "app" } }, pages)).toMatchObject({ href: "/hub", label: "Open the Hub" });
    expect(targetOf({ source: { app: "a-weird", by: "app" } }, () => "a b/c")).toMatchObject({ href: "/hub/page?id=a%20b%2Fc" });
  });
});

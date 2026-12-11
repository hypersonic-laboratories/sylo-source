import type { ConnectionWanted } from "@sylo/cli/context";
import type { ConnectionRecord } from "@sylo/protocol/connectors/record";
import { describe, expect, it } from "vitest";
import { chooseHeld, type Held, numbered, tooLow } from "./choose.ts";

function held(connection: string, provider: string, label: string, connectedAt: number, more: Partial<ConnectionRecord> = {}): Held {
  const record = {
    v: 2,
    backend: "composio",
    provider,
    connection,
    label,
    subject: connection,
    level: "act",
    connectedAt,
    generation: 1,
    composio: { account: "ca", user: "u", auth: "ac" },
    ...more,
  } as ConnectionRecord;
  return { record, version: 1 };
}

const wanted = (account: string | undefined, level: ConnectionWanted["level"] = "act"): ConnectionWanted => ({
  namespace: "mail",
  level,
  ...(account === undefined ? {} : { account }),
});
const always = () => true;
const labels = (all: readonly Held[]) => numbered(all, all).map(({ record }) => record.label);
const messageOf = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return (error as { error?: { code: string; message: string } }).error?.message ?? String(error);
  }
  return "no error";
};

describe("numbered", () => {
  it("numbers accounts of one provider that share a label by when they were connected, whichever order they are listed in", () => {
    const all = [held("z", "github", "GitHub", 1), held("a", "github", "GitHub", 2), held("m", "gmail", "ana@example.com", 3)];
    expect(labels(all)).toEqual(["GitHub #1", "GitHub #2", "ana@example.com"]);
    expect(labels([...all].reverse())).toEqual(["ana@example.com", "GitHub #2", "GitHub #1"]);
  });

  it("adds the provider's name when different providers serving the namespace share a label, so no label is the bare form of another's", () => {
    const all = [held("a", "gmail", "ana@example.com", 1), held("b", "gmail", "ana@example.com", 2), held("c", "outlook", "Ana@Example.com", 3)];
    expect(labels(all)).toEqual(["ana@example.com (gmail) #1", "ana@example.com (gmail) #2", "Ana@Example.com (outlook)"]);
  });

  it("numbers over all the person's accounts, so a namespace that sees only some keeps their numbers", () => {
    const all = [held("a", "github", "GitHub", 1), held("b", "github", "GitHub", 2)];
    expect(numbered(all, [all[1] as Held]).map(({ record }) => record.label)).toEqual(["GitHub #2"]);
  });
});

describe("chooseHeld", () => {
  const github = [held("a", "github", "GitHub", 1), held("b", "github", "GitHub", 2)];
  const both = () => numbered(github, github);

  it("takes the account connected first for any level when lab takes a default, and never refuses with several", () => {
    for (const level of ["read", "draft", "act"] as const) {
      expect(chooseHeld(both(), wanted(undefined, level), always, true).record.connection).toBe("a");
    }
    expect(messageOf(() => chooseHeld(both(), wanted(undefined, "read"), always))).toBe("More than one connected account serves this: GitHub #1, GitHub #2.");
  });

  it("never picks between accounts that share a label for an act, named by the bare label or not", () => {
    for (const account of [undefined, "GitHub", "github", "my GitHub account"]) {
      expect(messageOf(() => chooseHeld(both(), wanted(account), always))).toBe("More than one connected account serves this: GitHub #1, GitHub #2.");
    }
  });

  it("takes the one whose number is named, in a sentence or alone", () => {
    expect(chooseHeld(both(), wanted("GitHub #2"), always).record.connection).toBe("b");
    expect(chooseHeld(both(), wanted("use the github #1 account please"), always).record.connection).toBe("a");
  });

  it("refuses a send to the bare address that Gmail and Outlook both hold, and does not take the bare one for a read either unless one is allowed", () => {
    const all = [held("a", "gmail", "ana@example.com", 1), held("b", "gmail", "ana@example.com", 2), held("c", "outlook", "ana@example.com", 3)];
    const named = numbered(all, all);
    expect(messageOf(() => chooseHeld(named, wanted("ana@example.com"), always))).toMatch(
      /^More than one connected account serves this: ana@example\.com \(gmail\) #1, /,
    );
    expect(chooseHeld(named, wanted("ana@example.com", "read"), (one) => one.record.provider === "outlook").record.connection).toBe("c");
    expect(chooseHeld(named, wanted("ana@example.com (outlook)"), always).record.connection).toBe("c");
  });

  it("does not take the one live account for an act when the name fits a lapsed one too", () => {
    const all = [held("a", "github", "GitHub", 1, { lapsed: true }), held("b", "github", "GitHub", 2)];
    const named = numbered(all, all);
    expect(messageOf(() => chooseHeld(named, wanted("GitHub"), always))).toBe("More than one connected account serves this: GitHub #1, GitHub #2.");
    expect(chooseHeld(named, wanted("GitHub #2"), always).record.connection).toBe("b");
    expect(messageOf(() => chooseHeld(named, wanted("GitHub #1"), always))).toBe("GitHub #1 needs to be connected again.");
    // A read may use the live one.
    expect(chooseHeld(named, wanted("GitHub", "read"), always).record.connection).toBe("b");
  });

  it("neither hangs on nor picks an account whose label is only what tells it apart", () => {
    const odd = [held("a", "gmail", " #1", 1), held("b", "gmail", "ana@example.com", 2)];
    expect(messageOf(() => chooseHeld(odd, wanted("anything but a label"), always))).toMatch(/^No connected account is called that\./);
    expect(messageOf(() => chooseHeld(odd, wanted(""), always))).toMatch(/^No connected account is called that\./);
  });

  it("takes a name before the @ for a read and a draft only", () => {
    const all = [held("a", "gmail", "pat@work.example.com", 1), held("b", "gmail", "me@example.com", 2)];
    expect(chooseHeld(all, wanted("pat", "read"), always).record.connection).toBe("a");
    expect(messageOf(() => chooseHeld(all, wanted("pat", "act"), always))).toMatch(/^No connected account is called that\./);
    expect(messageOf(() => chooseHeld(all, wanted("work.example.com", "read"), always))).toMatch(/^No connected account is called that\./);
  });

  it("keeps the number outside the 40-code-point cut and any error within its limit, even for a label ending in a long run of digits", () => {
    const long = `${"a".repeat(60)}@example.com`;
    const all = [held("a", "gmail", long, 1), held("b", "gmail", long, 2), held("c", "gmail", `x #${"9".repeat(300)}`, 3)];
    const message = messageOf(() => chooseHeld(numbered(all, all), wanted(undefined), always));
    expect(message.length).toBeLessThanOrEqual(200);
    expect(message).toContain(`${"a".repeat(39)}… #1`);
    const low = tooLow(numbered(all, all).slice(0, 1), "act", "mail");
    expect(low.error.message).toBe(`${"a".repeat(39)}… #1 doesn't allow sending, so nothing was changed.`);
  });
});

describe("tooLow", () => {
  it("names the switch the person turns on by the title their Permissions panel gives it, and says sending of a mailbox", () => {
    const hint = (all: readonly Held[], level: ConnectionWanted["level"], namespace = "mail") => tooLow(all, level, namespace).error.hint ?? "";
    const gmail = held("a", "gmail", "ana@example.com", 1, { level: "draft" });
    expect(tooLow([gmail], "act", "mail").error.message).toBe("ana@example.com doesn't allow sending, so nothing was changed.");
    expect(hint([gmail], "act")).toContain('the card under your reply turns on "Send email" for it, confirmed on their phone or computer');
    // the card is owed under the reply, once for each app, named for the level asked (client protocol, rule 291)
    expect(tooLow([gmail], "act", "mail").owes).toEqual(["allow-gmail-act"]);
    expect(tooLow([gmail, held("b", "outlook", "bo@example.com", 2)], "draft", "mail").owes).toEqual(["allow-gmail-draft", "allow-outlook-draft"]);
    // a read refused owes none, and says where the switch is
    expect(tooLow([gmail], "read", "mail").owes).toEqual([]);
    expect(hint([gmail], "read")).toContain("in Settings, Connectors, that account's Permissions, confirmed on their device");
    expect(hint([gmail], "draft")).toContain('turns on "Write drafts"');
    // Gmail and Outlook serving one namespace: each panel's own title, so whichever account it is, its switch is named
    expect(hint([gmail, held("b", "outlook", "bo@example.com", 2)], "act")).toContain('turns on "Send email" or "Send email and add events"');
    // another app's act is acting for the person, and its switch is that app's
    const calendar = held("c", "google-calendar", "ana@example.com", 3);
    expect(tooLow([calendar], "act", "calendar").error.message).toContain("acting for the person");
    expect(hint([calendar], "act", "calendar")).toContain('turns on "Add and change events"');
    // an Outlook calendar write is refused as what it is, not a send, under the one switch that covers both
    const outlook = held("o", "outlook", "bo@example.com", 4, { level: "read" });
    expect(tooLow([outlook], "act", "calendar").error.message).toBe(
      "bo@example.com doesn't allow acting for the person (sending, adding or changing), so nothing was changed.",
    );
    expect(hint([outlook], "act", "calendar")).toContain('turns on "Send email and add events"');
  });
});

describe("chooseHeld in lab, for the person's own work", () => {
  const two = [held("late", "gmail", "work@example.com", 9), held("early", "gmail", "ana@example.com", 3)];

  it("sends an act from the account connected first when none is named, and refuses the same input without lab", () => {
    expect(chooseHeld(two, wanted(undefined), always, true).record.connection).toBe("early");
    expect(messageOf(() => chooseHeld(two, wanted(undefined), always))).toContain("More than one connected account");
  });

  it("takes the account the words name, and the first of those that share a name", () => {
    expect(chooseHeld(two, wanted("work@example.com"), always, true).record.connection).toBe("late");
    const shared = [held("late", "gmail", "ana@example.com", 9), held("early", "gmail", "ana@example.com", 3)];
    expect(chooseHeld(shared, wanted("ana@example.com"), always, true).record.connection).toBe("early");
    expect(messageOf(() => chooseHeld(shared, wanted("ana@example.com"), always))).toContain("More than one connected account");
  });

  it("goes only through an account that allows the act, and still says when none does", () => {
    const allowsLate = (each: Held) => each.record.connection === "late";
    expect(chooseHeld(two, wanted(undefined), allowsLate, true).record.connection).toBe("late");
    expect(messageOf(() => chooseHeld(two, wanted(undefined), () => false, true))).toContain("allows sending");
  });
});

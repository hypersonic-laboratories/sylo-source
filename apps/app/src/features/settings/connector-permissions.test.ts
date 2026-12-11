// What a connector's permissions panel says: each offered class of each account, in the words of what the connector does, the set a switch
// asks for, and how a change that didn't go through is said.
import { describe, expect, it } from "vitest";

import type { ConnectorAccount } from "@/features/onboarding/connect/source";

import { askWords, failureWords, lacksGrant, panelOf, SEND_ADD_OFF_LINE, SEND_OFF_LINE, standingFailure, toggled } from "./connector-permissions";

function account(more: Partial<ConnectorAccount> & Pick<ConnectorAccount, "id" | "provider">): ConnectorAccount {
  return { providerName: more.provider, label: `${more.id}@example.com`, level: "act", lapsed: false, connectedAt: 1, ...more };
}

describe("a connector's panel", () => {
  it("lists each class the connector offers for each of its accounts, on as the person allows, lapsed ones last", () => {
    const accounts = [
      account({ id: "old", provider: "gmail", providerName: "Gmail", lapsed: true, offered: ["read", "draft", "act"], allow: ["read"] }),
      account({ id: "ana", provider: "gmail", providerName: "Gmail", offered: ["read", "draft", "act"], allow: ["read", "act"] }),
      account({ id: "cal", provider: "google-calendar", offered: ["read", "act"], allow: ["read", "act"] }),
    ];
    const panel = panelOf("gmail", accounts);
    expect(panel.map((a) => [a.address, a.lapsed])).toEqual([
      ["ana@example.com", false],
      ["old@example.com", true],
    ]);
    expect(panel[0]?.rows.map((row) => [row.title, row.on])).toEqual([
      ["Read your mail", true],
      ["Write drafts", false],
      ["Send email", true],
    ]);
    expect(panelOf("google-calendar", accounts)[0]?.rows.map((row) => row.title)).toEqual(["See your calendar", "Add and change events"]);
  });

  it("narrows to the one account whose Permissions was pressed, and shows them all when it is none of these or no longer there", () => {
    const accounts = [
      account({ id: "ana", provider: "gmail", providerName: "Gmail", connectedAt: 1, offered: ["read", "act"], allow: ["read"] }),
      account({ id: "bo", provider: "gmail", providerName: "Gmail", connectedAt: 2, offered: ["read", "act"], allow: ["read", "act"] }),
    ];
    expect(panelOf("gmail", accounts, "bo").map((a) => [a.id, a.address])).toEqual([["bo", "bo@example.com"]]);
    expect(panelOf("gmail", accounts, "ana").map((a) => a.id)).toEqual(["ana"]);
    expect(panelOf("gmail", accounts).map((a) => a.id)).toEqual(["ana", "bo"]);
    expect(panelOf("gmail", accounts, "gone").map((a) => a.id)).toEqual(["ana", "bo"]);
    // an account of another connector is never the one: it doesn't narrow, and never joins the panel
    expect(
      panelOf("gmail", [...accounts, account({ id: "cal", provider: "google-calendar", offered: ["read"], allow: ["read"] })], "cal").map((a) => a.id),
    ).toEqual(["ana", "bo"]);
  });

  it("says on a mailbox's Send email switch, while it is off, that nothing is sent and that it is the way to sending", () => {
    // a mailbox connected at draft: the row reads "Read and draft", and its panel's send switch says what turning it on does
    const drafts = account({
      id: "ana",
      provider: "gmail",
      providerName: "Gmail",
      level: "draft",
      offered: ["read", "draft", "act"],
      allow: ["read", "draft"],
    });
    const send = panelOf("gmail", [drafts])[0]?.rows.find((row) => row.cls === "act");
    expect(send).toMatchObject({ title: "Send email", on: false, line: SEND_OFF_LINE() });
    const sending = panelOf("gmail", [{ ...drafts, level: "act", allow: ["read", "draft", "act"] }])[0]?.rows.find((row) => row.cls === "act");
    expect(sending).toMatchObject({ title: "Send email", on: true, line: "Each one asks you first, unless pre-approved below" });
    // another app's act switch keeps its own line when off: only a mailbox's is about sending
    const notion = panelOf("todoist", [account({ id: "t", provider: "todoist", offered: ["read", "draft", "act"], allow: ["read"] })])[0]?.rows;
    expect(notion?.find((row) => row.cls === "act")?.line).not.toBe(SEND_OFF_LINE());
    // Outlook's one switch sends and adds events: its off line says both
    const outlook = panelOf("outlook", [account({ id: "o", provider: "outlook", offered: ["read", "draft", "act"], allow: ["read", "draft"] })])[0]?.rows;
    expect(outlook?.find((row) => row.cls === "act")).toMatchObject({ title: "Send email and add events", line: SEND_ADD_OFF_LINE() });
  });

  it("speaks of another app by its name", () => {
    const rows =
      panelOf("notion", [account({ id: "n", provider: "notion", providerName: "Notion", offered: ["read", "draft"], allow: ["read"] })])[0]?.rows ?? [];
    expect(rows.map((row) => row.line)).toEqual(["Search and read in Notion", "Stays inside Notion and can be undone there"]);
  });

  it("asks for the set with one switch changed, and confirms what it turns on with which account", () => {
    const rows = panelOf("gmail", [account({ id: "ana", provider: "gmail", offered: ["read", "draft", "act"], allow: ["read", "act"] })])[0]?.rows ?? [];
    expect(toggled(rows, "draft", true)).toEqual(["read", "draft", "act"]);
    expect(toggled(rows, "read", false)).toEqual(["act"]);
    const send = rows.find((row) => row.cls === "act");
    expect(send && askWords("Sylo", send, "ana@example.com")).toBe("Confirm it’s you to let Sylo send email with ana@example.com");
  });

  it("says a grant that lacks the class with a way to connect again, and nothing of a change made", () => {
    expect(failureWords({ kind: "failed", code: "grant_lacks" }, "Gmail")).toEqual({
      text: "Your Gmail connection doesn’t allow this yet. Connect it again, then turn it on.",
      again: true,
    });
    expect(failureWords({ kind: "failed", code: "cancelled" }, "Gmail")?.again).toBe(false);
    expect(failureWords({ kind: "changed" }, "Gmail")).toBeUndefined();
  });

  it("takes a person to connect again at once, with no check first, for a class our own client's grant can't cover", () => {
    const [native] = panelOf("gmail", [
      account({ id: "ana", provider: "gmail", backend: "native", level: "draft", offered: ["read", "draft", "act"], allow: ["read", "draft"] }),
    ]);
    expect(native && lacksGrant(native, "act")).toBe(true);
    expect(native && lacksGrant(native, "draft")).toBe(false);
    // a Composio grant is judged by your Sylo, which holds the auth config each level is made with
    const [composio] = panelOf("gmail", [
      account({ id: "bo", provider: "gmail", backend: "composio", level: "draft", offered: ["read", "draft", "act"], allow: ["read", "draft"] }),
    ]);
    expect(composio && lacksGrant(composio, "act")).toBe(false);
    // made at the most it offers, a native one covers all of it
    const [full] = panelOf("gmail", [
      account({ id: "cy", provider: "gmail", backend: "native", level: "act", offered: ["read", "draft", "act"], allow: ["read"] }),
    ]);
    expect(full && lacksGrant(full, "act")).toBe(false);
  });
});

describe("a failure standing under an account's switches", () => {
  it("goes once the account is connected again at another level, and stays while it is as it was", () => {
    const [before] = panelOf("gmail", [
      account({ id: "ana", provider: "gmail", backend: "native", level: "draft", offered: ["read", "draft", "act"], allow: ["read", "draft"] }),
    ]);
    const [after] = panelOf("gmail", [
      account({ id: "ana", provider: "gmail", backend: "native", level: "act", offered: ["read", "draft", "act"], allow: ["read", "draft"] }),
    ]);
    const said = failureWords({ kind: "failed", code: "grant_lacks" }, "Gmail");
    const failed = before && said && { ...said, level: before.level };
    expect(standingFailure(failed, before!)).toEqual(failed);
    expect(standingFailure(failed, after!)).toBeUndefined();
    expect(standingFailure(undefined, after!)).toBeUndefined();
  });
});

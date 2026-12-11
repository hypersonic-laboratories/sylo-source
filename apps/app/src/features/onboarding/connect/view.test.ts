// What the connect screens say: the levels, the connect sheet, the question before a disconnect, and that none of it uses a word the app
// doesn't use or claims something this stack doesn't do.

import { backendsOf } from "@sylo/connectors/entry";
import { allowedClasses, offeredClasses } from "@sylo/connectors/permissions";
import { CONNECTORS, PROVIDERS } from "@sylo/connectors/providers";
import { describe, expect, it } from "vitest";

import { AI_RECIPIENTS } from "../../privacy/disclosure";
import { account, DEV_OFFERED, DEV_STATES, type DevState, devCore } from "./fake-core";
import { LiveConnectors, offeredProviders, tableProviders } from "./live";
import { lookOf } from "./look";
import { type ConnectorProvider, type ConnectorsState, LEVELS, startingLevel } from "./source";
import {
  accessWords,
  accountsWords,
  addWords,
  composioIntroWords,
  connectorDetail,
  connectorsNote,
  connectorsView,
  connectWords,
  disconnectWords,
  eitherOf,
  emptyConnectedWords,
  endWords,
  FEATURED,
  holding,
  levelChoice,
  mailboxes,
  mailboxPickWords,
  matchesSearch,
  noMatchWords,
  phaseWords,
  rowAction,
  sharesGrant,
  tellEnd,
  tellRemoval,
} from "./view";

const [GMAIL] = tableProviders(PROVIDERS) as [ConnectorProvider];
const YOU = account("conn-you", "gmail", "you@example.com");
/** Slack as the edge offers it: on Composio's managed app, whose grant cannot be narrowed and which other products share. */
const SLACK: ConnectorProvider = {
  id: "slack",
  name: "Slack",
  levels: ["read", "act"],
  revokes: true,
  revokesWhenWider: true,
  mail: false,
  backend: "composio",
  namesComposio: true,
};
const SLACK_READ = { ...account("conn-slack", "slack", "Acme (Ana)"), level: "read" as const, reach: "read" as const };

describe("the levels", () => {
  it("are offered in the sheet lowest first, each saying what it adds, and sending only after a yes in Chat", () => {
    expect(GMAIL.levels.map((level) => levelChoice(level, GMAIL.mail))).toEqual([
      { title: "Read", line: "Search your mail and read messages." },
      { title: "Read and draft", line: "Also save drafts in the account, for you to send." },
      { title: "Read, draft and send", line: "Also send for you, each time only after your yes in Chat." },
    ]);
    // a provider this build can't say more about gets the names alone, and is never said to send
    expect(LEVELS.map((level) => levelChoice(level, false).title)).toEqual(["Read", "Read and draft", "Read, draft and act"]);
    expect(levelChoice("read", false).line).toBeUndefined();
    // a provider whose top level is draft, such as Notion, offers writing in the account itself
    expect(levelChoice("draft", false, ["read", "draft"], "notion")).toEqual({ title: "Read and write", line: "Also add and change things in the account." });
    expect(levelChoice("draft", false, ["read", "draft"], "google-tasks").line).toBe("Also add and change things in the account.");
    // a provider that only adds (Dropbox, Drive, Sheets, Docs, OneDrive) never says it changes
    for (const id of ["dropbox", "google-drive", "google-sheets", "google-docs", "onedrive", undefined]) {
      expect(levelChoice("draft", false, ["read", "draft"], id)).toEqual({ title: "Read and write", line: "Also add things to the account." });
    }
    expect(levelChoice("draft", false, ["read", "draft", "act"]).title).toBe("Read and draft");
  });

  it("start on the most a provider offers, which is its read-and-write level", () => {
    expect(startingLevel(["read", "draft", "act"])).toBe("act");
    expect(startingLevel(["read", "act"])).toBe("act");
    expect(startingLevel(["read", "draft"])).toBe("draft");
    expect(startingLevel(["read"])).toBe("read");
    expect(startingLevel(["draft", "act"])).toBe("act");
    expect(startingLevel([])).toBe("read");
  });

  it("start every connector, through either backend, on the most it offers: every class is allowed, and Read is one tap down", () => {
    expect(CONNECTORS.size).toBeGreaterThan(10);
    for (const entry of CONNECTORS.values()) {
      for (const backend of backendsOf(entry)) {
        const offered = offeredClasses(entry, backend);
        expect(offered.length, `${entry.id} through ${backend}`).toBeGreaterThan(0);
        const [provider] = offeredProviders([{ id: entry.id, name: entry.name, levels: offered, backend, namesComposio: false, moving: false }]);
        const levels = provider?.levels ?? [];
        const level = startingLevel(levels);
        expect(level, `${entry.id} through ${backend}`).toBe(levels.at(-1));
        // connecting there allows every class the connector offers
        expect(allowedClasses(offered, level, undefined).allow, `${entry.id} through ${backend}`).toEqual(offered);
        // Read is the first row, one tap from the default
        expect(levels[0], `${entry.id} through ${backend}`).toBe("read");
      }
    }
    expect(
      startingLevel(
        offeredProviders([{ id: "gmail", name: "Gmail", levels: ["read", "draft", "act"], backend: "composio", namesComposio: true, moving: false }])[0]
          ?.levels ?? [],
      ),
    ).toBe("act");
  });
});

describe("the connect sheet", () => {
  it("says whose page the sign-in is, that the level chosen is kept to, and where what is read goes", () => {
    const words = connectWords(GMAIL, "Sylo");
    expect(words).toEqual({
      title: "Connect Gmail",
      lede: "You sign in on Google’s page, so Sylo never sees your password.",
      choose: "What Sylo may do",
      small:
        "Google’s page may list more than you choose here, but Sylo keeps to your choice. What Sylo reads in the account is sent to the same companies as your messages, to write replies.",
      go: "Continue to Google",
      goHint: "Opens Google’s sign-in",
      cancel: "Cancel",
    });
  });

  it("names the account when one that lapsed is connected again", () => {
    const words = connectWords(GMAIL, "Sylo", { ...YOU, lapsed: true });
    expect(words.title).toBe("Connect Gmail again");
    expect(words.lede).toBe("Sign in to you@example.com to connect it again. You sign in on Google’s page, so Sylo never sees your password.");
  });

  it("says nothing about mail for a provider that isn't a mailbox", () => {
    const notes: ConnectorProvider = { id: "notes", name: "Notes", levels: ["read"], revokes: false, mail: false };
    expect(connectWords(notes, "Sylo").small).toBe("Notes’s page may list more than you choose here, but Sylo keeps to your choice.");
    expect(lookOf("notes", "Notes")).toMatchObject({ company: "Notes", covers: "", letter: "N" });
  });
});

describe("the connect sheet's first step, where the person's email could be in more than one mailbox", () => {
  const OUTLOOK: ConnectorProvider = { id: "outlook", name: "Outlook", levels: ["read", "draft", "act"], revokes: true, mail: true };
  const FASTMAIL: ConnectorProvider = { id: "fastmail", name: "Fastmail", levels: ["read"], revokes: false, mail: true };
  const DRIVE: ConnectorProvider = { id: "google-drive", name: "Google Drive", levels: ["read"], revokes: true, mail: false };

  it("keeps only the mailboxes, in the order they are offered", () => {
    expect(mailboxes([GMAIL]).map((p) => p.id)).toEqual(["gmail"]);
    expect(mailboxes([GMAIL, DRIVE, OUTLOOK]).map((p) => p.id)).toEqual(["gmail", "outlook"]);
    expect(mailboxes([OUTLOOK, DRIVE, FASTMAIL, GMAIL]).map((p) => p.id)).toEqual(["outlook", "fastmail", "gmail"]);
    expect(mailboxes([DRIVE])).toEqual([]);
    // this build's own table, until the person's Sylo says what it offers: Gmail and Outlook
    expect(mailboxes(tableProviders(PROVIDERS)).map((p) => p.id)).toEqual(["gmail", "outlook"]);
  });

  it("names one, two, or a list of three or more", () => {
    expect(eitherOf([])).toBe("");
    expect(eitherOf(["Gmail"])).toBe("Gmail");
    expect(eitherOf(["Gmail", "Outlook"])).toBe("Gmail or Outlook");
    expect(eitherOf(["Gmail", "Outlook", "Fastmail"])).toBe("Gmail, Outlook or Fastmail");
    expect(eitherOf(["Gmail", "Outlook", "Fastmail", "iCloud Mail"])).toBe("Gmail, Outlook, Fastmail or iCloud Mail");
  });

  it("asks which, one row a mailbox by its name and what it covers, each row worded the same way and none put first", () => {
    const words = mailboxPickWords([GMAIL, OUTLOOK], "Sylo");
    expect(words).toEqual({
      title: "Connect your email",
      lede: "Choose where your email is.",
      rows: [
        { id: "gmail", name: "Gmail", covers: "Gmail and Google Workspace", label: "Gmail, Gmail and Google Workspace" },
        { id: "outlook", name: "Outlook", covers: "Outlook.com and Microsoft 365", label: "Outlook, Outlook.com and Microsoft 365" },
      ],
      hint: "Next, you choose what Sylo may do with it",
      cancel: "Cancel",
    });
    // every row has the same parts and nothing else: no row is marked chosen, suggested or first
    for (const row of words.rows) expect(Object.keys(row)).toEqual(["id", "name", "covers", "label"]);
    // the order is the order offered, whichever it is
    expect(mailboxPickWords([OUTLOOK, GMAIL], "Sylo").rows.map((row) => row.id)).toEqual(["outlook", "gmail"]);
  });

  it("lists three, and names a mailbox it has no more words for by its name alone", () => {
    const rows = mailboxPickWords([GMAIL, OUTLOOK, FASTMAIL], "Sylo").rows;
    expect(rows.map((row) => row.label)).toEqual(["Gmail, Gmail and Google Workspace", "Outlook, Outlook.com and Microsoft 365", "Fastmail"]);
    expect(rows[2]).toEqual({ id: "fastmail", name: "Fastmail", covers: "", label: "Fastmail" });
  });
});

describe("the connectors your Sylo offers", () => {
  const offered = offeredProviders(DEV_OFFERED);
  const of = (id: string) => offered.find((p) => p.id === id) as ConnectorProvider;

  it("are listed in groups (email, calendar, files, notes and to-dos, code), each in your Sylo's order, with no Connected section until one is", () => {
    const view = connectorsView({ status: "ready", providers: offered, accounts: [], attempt: undefined, ended: undefined, removals: {} });
    expect(view.available.map((s) => [s.title, s.rows.map((r) => r.name)])).toEqual([
      ["Email", ["Gmail", "Outlook"]],
      ["Calendar", ["Google Calendar"]],
      ["Files and documents", ["Google Drive", "Google Docs", "Google Sheets", "OneDrive", "Dropbox"]],
      ["Notes and to-dos", ["Google Tasks", "Notion", "Todoist"]],
      ["Code", ["GitHub"]],
      ["More apps", ["Slack"]],
    ]);
  });

  it("say how many accounts a connected provider has, with View, and what an unconnected one covers, with Connect; the Connected tab lists only the first", () => {
    const calendar = account("conn-cal", "google-calendar", "you@example.com", { connectedAt: 2 });
    const view = connectorsView({ status: "ready", providers: offered, accounts: [calendar, YOU], attempt: undefined, ended: undefined, removals: {} });
    expect(view.available.map((s) => s.title)).toEqual(["Email", "Calendar", "Files and documents", "Notes and to-dos", "Code", "More apps"]);
    expect(view.available[0]?.rows.map((r) => [r.key, r.line, r.action])).toEqual([
      ["connect:gmail", "1 account connected", "View"],
      ["connect:outlook", "Outlook.com and Microsoft 365", "Connect"],
    ]);
    expect(view.connected.map((r) => [r.key, r.line, r.action])).toEqual([
      ["connect:gmail", "1 account connected", "View"],
      ["connect:google-calendar", "1 account connected", "View"],
    ]);
  });

  it("open the sheet on a step saying your Sylo connects them through Composio, and where the provider's page will name it", () => {
    expect(composioIntroWords(of("gmail"), "your Sylo")).toEqual({
      title: "Your Sylo uses Composio to connect Gmail",
      facts: [
        { key: "keeps", text: "Composio keeps your Gmail sign-in. Your Sylo never holds your password or a token for it." },
        { key: "asks", text: "Your Sylo uses it only for what you ask, and only as far as you allow on the next step." },
        { key: "through", text: "What your Sylo asks of Gmail, and what comes back, goes through Composio’s servers on the way." },
      ],
      named: "Google’s page will say Composio is asking for access. That’s expected.",
      go: "Continue",
      cancel: "Cancel",
    });
    expect(composioIntroWords(of("notion"), "Juniper")?.title).toBe("Juniper uses Composio to connect Notion");
    // through our own app inside Composio, the provider's page names us, so the step doesn't say it names Composio
    const own = { ...of("todoist"), namesComposio: false, moving: false };
    expect(composioIntroWords(own, "Sylo")).toMatchObject({ title: "Sylo uses Composio to connect Todoist" });
    expect(composioIntroWords(own, "Sylo")).not.toHaveProperty("named");
    // our own client's sheet has no such step
    expect(composioIntroWords(GMAIL, "Sylo")).toBeUndefined();
    expect(composioIntroWords({ ...of("gmail"), backend: "native" }, "Sylo")).toBeUndefined();
  });

  it("leave Composio to that first step, and say on the level step only what the person picks there (Notion's pages)", () => {
    expect(connectWords(of("gmail"), "Sylo").before).toBeUndefined();
    expect(connectWords(of("notion"), "Sylo").before).toBe("There you choose which pages Sylo can see. To share more later, connect Notion again.");
    expect(connectWords(GMAIL, "Sylo").before).toBeUndefined();
    // Notion's own sign-in picks no pages: it gives whatever the person can open there
    expect(connectWords({ ...of("notion"), backend: "native" }, "Sylo").before).toBeUndefined();
    expect(lookOf("notion", "Notion", "native").covers).toBe("Everything you can open in Notion");
    expect(lookOf("notion", "Notion", "composio").covers).toBe("The pages you choose to share");
  });

  it("say what a connection allows without naming Composio, and only a provider with drafts is said to draft", () => {
    const calendar = account("conn-cal", "google-calendar", "you@example.com", { level: "act", backend: "composio" });
    const state = { status: "ready", providers: offered, accounts: [calendar], attempt: undefined, ended: undefined, removals: {} } as const;
    const row = connectorsView(state).accounts.find((r) => r.key === "conn-cal");
    expect(row).toMatchObject({ line: "Read and act" });
    expect(row?.label).not.toContain("Composio");
    expect(levelChoice("act", false, of("github").levels).title).toBe("Read and act");
    expect(levelChoice("act", false, of("todoist").levels).title).toBe("Read, draft and act");
  });
});

describe("a connector's status and its buttons", () => {
  it("say how many accounts are connected: none says nothing, one is singular, many are plural", () => {
    expect(accountsWords(0)).toBe("");
    expect(accountsWords(1)).toBe("1 account connected");
    expect(accountsWords(2)).toBe("2 accounts connected");
    expect(accountsWords(11)).toBe("11 accounts connected");
  });

  it("say an account that needs connecting again after the connected ones, or alone", () => {
    expect(accountsWords(0, 1)).toBe("Needs connecting again");
    expect(accountsWords(0, 3)).toBe("3 accounts need connecting again");
    expect(accountsWords(1, 1)).toBe("1 account connected, 1 needs connecting again");
    expect(accountsWords(2, 2)).toBe("2 accounts connected, 2 need connecting again");
  });

  it("make a row's button View once there is an account, and the detail's button Connect another account", () => {
    expect([0, 1, 2, 5].map(rowAction)).toEqual(["Connect", "View", "View", "View"]);
    expect(addWords(0, "Gmail")).toBe("Connect Gmail");
    expect(addWords(1, "Gmail")).toBe("Connect another account");
    expect(addWords(2, "Gmail")).toBe("Connect another account");
  });

  it("say what an account allows from the classes that are on, in the sheet's words: a mailbox that only drafts never reads as one that sends", () => {
    const offered = ["read", "draft", "act"] as const;
    const gmail = { provider: "gmail", offered };
    expect(accessWords({ ...gmail, level: "read", offered: ["read"], allow: ["read"] })).toBe("Read only");
    expect(accessWords({ ...gmail, level: "draft", allow: ["read", "draft"] })).toBe("Read and draft");
    // connected at act with Send email off: it drafts and doesn't send, whatever the level says
    expect(accessWords({ ...gmail, level: "act", allow: ["read", "draft"] })).toBe("Read and draft");
    expect(accessWords({ ...gmail, level: "act", allow: ["read", "draft", "act"] })).toBe("Read, draft and send");
    expect(accessWords({ ...gmail, level: "act", allow: ["read", "act"] })).toBe("Read and send");
    // a mailbox's words match the sheet's level it was connected at
    expect(accessWords({ ...gmail, level: "draft", allow: ["read", "draft"] })).toBe(levelChoice("draft", true).title);
    expect(accessWords({ ...gmail, level: "act", allow: ["read", "draft", "act"] })).toBe(levelChoice("act", true).title);
    // another app: its act is acting, and a draft that changes the account itself, with nothing above it, is writing
    expect(accessWords({ provider: "todoist", level: "act", offered, allow: ["read", "draft", "act"] })).toBe("Read, draft and act");
    expect(accessWords({ provider: "google-calendar", level: "act", offered: ["read", "act"], allow: ["read", "act"] })).toBe("Read and act");
    expect(accessWords({ provider: "notion", level: "draft", offered: ["read", "draft"], allow: ["read", "draft"] })).toBe("Read and write");
    expect(accessWords({ ...gmail, level: "act", allow: ["read"] })).toBe("Read only");
    expect(accessWords({ ...gmail, level: "act", allow: ["act"] })).toBe("Write only");
    expect(accessWords({ ...gmail, level: "act", allow: [] })).toBe("Nothing allowed");
    // what the grant doesn't reach is not said, and a record kept without classes reads as its level
    expect(accessWords({ ...gmail, level: "read", allow: ["read", "act"] })).toBe("Read only");
    expect(accessWords({ provider: "gmail", level: "read" })).toBe("Read only");
    expect(accessWords({ provider: "gmail", level: "draft" })).toBe("Read and draft");
    expect(accessWords({ provider: "gmail", level: "act" })).toBe("Read, draft and send");
    // listed without its classes, a connector is said as it offers them: Notion at draft is writing, as its sheet says
    expect(accessWords({ provider: "notion", level: "draft", backend: "composio" })).toBe("Read and write");
    // a connector this build doesn't know: nothing is said of sending
    expect(accessWords({ provider: "fastpost", level: "act", offered: [], allow: [] })).toBe("Read and write");
  });

  const providers = offeredProviders(DEV_OFFERED);
  const ready = (accounts: ConnectorsState["accounts"], more: Partial<ConnectorsState> = {}): ConnectorsState => ({
    status: "ready",
    providers,
    accounts,
    attempt: undefined,
    ended: undefined,
    removals: {},
    ...more,
  });
  const mail = (id: string, label: string, more = {}) => account(id, "gmail", label, { connectedAt: id.length, ...more });

  it("show 0, 1 and N accounts on the row: what it covers and Connect, then the count and View", () => {
    const row = (accounts: ConnectorsState["accounts"]) => connectorsView(ready(accounts)).available[0]?.rows[0];
    expect(row([])).toMatchObject({ title: "Gmail", line: "Gmail and Google Workspace", action: "Connect", count: 0, state: "idle" });
    expect(row([mail("a", "a@example.com")])).toMatchObject({ line: "1 account connected", action: "View", count: 1, state: "idle" });
    expect(row([mail("a", "a@example.com"), mail("bb", "b@example.com")])).toMatchObject({ line: "2 accounts connected", action: "View", count: 2 });
    expect(row([mail("a", "a@example.com"), mail("bb", "b@example.com"), mail("ccc", "c@example.com")])).toMatchObject({
      line: "3 accounts connected",
      action: "View",
    });
  });

  it("keep View pressable while another connection is under way, and make Connect wait", () => {
    const attempt = { provider: "outlook", phase: "consent" } as const;
    const rows = connectorsView(ready([mail("a", "a@example.com")], { attempt })).available[0]?.rows ?? [];
    expect(rows.map((r) => [r.provider, r.action, r.state])).toEqual([
      ["gmail", "View", "idle"],
      ["outlook", "Connect", "busy"],
    ]);
    const other = connectorsView(ready([mail("a", "a@example.com")], { attempt: { provider: "notion", phase: "preparing" } })).available[0]?.rows ?? [];
    expect(other.map((r) => [r.provider, r.action, r.state])).toEqual([
      ["gmail", "View", "idle"],
      ["outlook", "Connect", "waiting"],
    ]);
  });

  it("list the Connected tab as the providers with an account, in the order offered", () => {
    expect(connectorsView(ready([])).connected).toEqual([]);
    const github = account("g", "github", "GitHub", { backend: "composio" });
    const view = connectorsView(ready([github, mail("a", "a@example.com")]));
    expect(view.connected.map((r) => [r.provider, r.line, r.action])).toEqual([
      ["gmail", "1 account connected", "View"],
      ["github", "1 account connected", "View"],
    ]);
  });

  it("make the detail's accounts and button follow the same count, with each account's access", () => {
    const none = connectorDetail(ready([]), "gmail");
    expect(none).toMatchObject({ name: "Gmail", status: "", accounts: [], unknown: false, add: { label: "Connect Gmail", state: "idle", note: "" } });
    const one = connectorDetail(ready([mail("a", "a@example.com", { level: "read" })]), "gmail");
    expect(one.status).toBe("1 account connected");
    expect(one.accounts.map((a) => [a.address, a.line])).toEqual([["a@example.com", "Read only"]]);
    expect(one.add).toMatchObject({ label: "Connect another account", name: "Connect another Gmail account" });
    const many = connectorDetail(ready([mail("a", "a@example.com", { level: "read" }), mail("bb", "b@example.com", { level: "act" })]), "gmail");
    expect(many.status).toBe("2 accounts connected");
    expect(many.accounts.map((a) => [a.address, a.line])).toEqual([
      ["a@example.com", "Read only"],
      ["b@example.com", "Read, draft and send"],
    ]);
    expect(many.add?.label).toBe("Connect another account");
  });

  it("say once, calmly, that the provider allowed more than the level uses, and never as a refusal", () => {
    const line = (extra: object) => connectorDetail(ready([{ ...SLACK_READ, ...extra }]), "slack").accounts.map((a) => [a.line, a.tone]);
    // the provider showed a grant wider than the level (its shared app holds what every product connected through it was given)
    expect(line({ wider: true })).toEqual([["Read only. Slack allowed more than this uses.", "secondary"]]);
    // an earlier, wider connect of Sylo's own: the reach says it
    expect(line({ reach: "act" })).toEqual([["Read only. Slack allowed more than this uses.", "secondary"]]);
    // a grant within the level says nothing more
    expect(line({})).toEqual([["Read only", "secondary"]]);
  });

  it("offer a browser no way to connect an app again while it holds a working account of it, which only a phone or desktop changes", () => {
    const held = (id: string, members: Record<string, unknown> = {}) => mail(id, "Account", { held: true, ...members });
    // a working held account: nothing to connect, and the accounts still list
    const one = connectorDetail(ready([held("a")]), "gmail");
    expect(one.add).toBeUndefined();
    expect(one.accounts).toHaveLength(1);
    // one that needs connecting again, or none, can connect (the browser's read-only record takes a lapsed one's place)
    expect(connectorDetail(ready([held("a", { lapsed: true })]), "gmail").add).toMatchObject({ label: "Connect another account" });
    expect(connectorDetail(ready([]), "gmail").add).toMatchObject({ label: "Connect Gmail" });
    // a connection under way keeps its Cancel while the account it makes arrives
    const busy = connectorDetail(ready([held("a")], { attempt: { provider: "gmail", phase: "consent" } }), "gmail");
    expect(busy.add).toMatchObject({ state: "busy", cancel: true });
  });

  it("say the phase under way on the detail's button, and offer Try again after a failure", () => {
    const busy = connectorDetail(ready([mail("a", "a@example.com")], { attempt: { provider: "gmail", phase: "consent" } }), "gmail");
    expect(busy.add).toMatchObject({ state: "busy", note: "Waiting for you on Google’s page…" });
    expect(busy.add).toMatchObject({ cancel: true });
    // another's page being waited on holds nothing back; only one still getting ready does
    const apart = connectorDetail(ready([mail("a", "a@example.com")], { attempt: { provider: "outlook", phase: "consent" } }), "gmail");
    expect(apart.add).toMatchObject({ state: "idle", note: "", cancel: false });
    const preparing = connectorDetail(ready([mail("a", "a@example.com")], { attempt: { provider: "outlook", phase: "preparing" } }), "gmail");
    expect(preparing.add).toMatchObject({ state: "waiting", note: "" });
    const starting = connectorDetail(ready([mail("a", "a@example.com")], { attempt: { provider: "gmail", phase: "preparing" } }), "gmail");
    expect(starting.add).toMatchObject({ state: "busy", cancel: false });
    const failed = connectorDetail(ready([mail("a", "a@example.com")], { ended: { provider: "gmail", end: { kind: "failed", code: "anything" } } }), "gmail");
    expect(failed.add).toMatchObject({ label: "Try again", note: "Couldn’t connect. Try again.", tone: "danger" });
  });

  it("show a lapsed account's detail with both ways on, and a provider this build doesn't offer without a way to connect", () => {
    const lapsed = connectorDetail(ready([mail("a", "a@example.com", { lapsed: true })]), "gmail");
    expect(lapsed.status).toBe("Needs connecting again");
    expect(lapsed.accounts[0]).toMatchObject({ state: "lapsed", reconnect: true });
    const post = account("p", "fastpost", "you@example.invalid");
    const unlisted = connectorDetail(ready([post]), "fastpost");
    expect(unlisted).toMatchObject({ name: "fastpost", status: "1 account connected", add: undefined, unknown: false });
    expect(connectorDetail(ready([]), "fastpost")).toMatchObject({ unknown: true });
  });
});

describe("the question before a disconnect", () => {
  it("names the account in full, says what stops and what is asked of the provider, and that it can't be undone", () => {
    expect(disconnectWords(YOU, GMAIL, "your Sylo")).toEqual({
      title: "Disconnect Gmail?",
      address: "you@example.com",
      body: "Your Sylo stops using this account. It asks Google to take back the permission you gave, and deletes the access it kept. This can’t be undone: to use the account again, you connect it again.",
      confirm: "Disconnect",
      keep: "Not now",
    });
  });

  it("doesn't say the provider is asked where it keeps its permission, or where this build doesn't know the provider", () => {
    const keeps = { ...GMAIL, revokes: false };
    expect(disconnectWords(YOU, keeps, "Sylo").body).toBe(
      "Sylo stops using this account and deletes the access it kept. Google keeps the permission you gave until you remove it there. This can’t be undone: to use the account again, you connect it again.",
    );
    const elsewhere = account("conn-post", "fastpost", "you@example.invalid");
    expect(disconnectWords(elsewhere, undefined, "Sylo").body).toBe(
      "Sylo stops using this account and deletes the access it kept. This can’t be undone: to use the account again, you connect it again.",
    );
  });

  it("says the provider is asked only with the last of the connections that share its permission", () => {
    const calendar = account("conn-cal", "google-calendar", "you@example.com");
    const providers = tableProviders(PROVIDERS);
    expect(sharesGrant(YOU, [YOU, calendar], providers)).toBe(true);
    expect(sharesGrant(YOU, [YOU], providers)).toBe(false);
    // a connection that needs connecting again, one through Composio, and one of another family hold nothing of the permission
    expect(sharesGrant(YOU, [YOU, { ...calendar, lapsed: true }], providers)).toBe(false);
    expect(sharesGrant(YOU, [YOU, { ...calendar, backend: "composio" }], providers)).toBe(false);
    expect(sharesGrant(YOU, [YOU, account("conn-mail", "outlook", "you@example.com")], providers)).toBe(false);
    // Google ends a grant per account: a connection of another Google account holds nothing of this one, and addresses compare without regard to case
    expect(sharesGrant(YOU, [YOU, account("conn-work", "google-calendar", "work@example.com")], providers)).toBe(false);
    expect(sharesGrant(YOU, [YOU, account("conn-cal2", "google-calendar", "You@Example.com")], providers)).toBe(true);
    const body = disconnectWords(YOU, GMAIL, "Sylo", true).body;
    expect(body).toBe(
      "Sylo stops using this account and deletes the access it kept. Google holds one permission for all of this Google account’s connections, so Sylo asks Google to take it back when the last of them is disconnected. This can’t be undone: to use the account again, you connect it again.",
    );
  });

  it("says Slack is asked to take its permission back only where the connection's reach is more than the narrowest level, and otherwise where the person finds it", () => {
    // For Slack the edge revokes at a disconnect only where Sylo asked for more than Read
    const asks =
      "Sylo stops using this account. It asks Slack to take back the permission you gave, which also ends the access of any other product you connected through Composio, and deletes the access it kept. This can’t be undone: to use the account again, you connect it again.";
    expect(disconnectWords({ ...SLACK_READ, level: "act", reach: "act" }, SLACK, "Sylo").body).toBe(asks);
    // a Read connection whose upgrade may have widened the grant, and one from before the reach was sealed that is at Read and act
    expect(disconnectWords({ ...SLACK_READ, reach: "act" }, SLACK, "Sylo").body).toBe(asks);
    const { reach: _, ...before } = { ...SLACK_READ, level: "act" as const };
    expect(disconnectWords(before, SLACK, "Sylo").body).toBe(asks);
    // a grant Sylo did not widen: the person is told it stays, and where it is listed
    const keeps = disconnectWords(SLACK_READ, SLACK, "Sylo").body;
    expect(keeps).toBe(
      "Sylo stops using this account and deletes the access it kept. Slack keeps the permission you gave until you remove it there, where Slack lists the app as Composio, which Sylo connects through, so removing it there also ends the access of any other product you connected through Composio. This can’t be undone: to use the account again, you connect it again.",
    );
    expect(keeps).not.toMatch(/asks Slack/);
    expect(disconnectWords({ ...SLACK_READ, reach: "none" }, SLACK, "Sylo").body).toBe(keeps);
    // a connector that does not say so is told as before
    expect(disconnectWords({ ...SLACK_READ, reach: "act" }, { ...SLACK, revokesWhenWider: false }, "Sylo").body).toContain("It asks Slack to take back");
    // where the provider's page does not name Composio, the line does not say it
    expect(disconnectWords({ ...SLACK_READ, reach: "act" }, { ...SLACK, namesComposio: false }, "Sylo").body).not.toMatch(/Composio/);
  });

  it("marks only a connector held to a table on Composio's managed app as taking its permission back only where Sylo asked for more", () => {
    const offered = offeredProviders(DEV_OFFERED);
    expect(offered.find((provider) => provider.id === "slack")).toMatchObject({ revokes: true, revokesWhenWider: true, namesComposio: true });
    expect(offered.filter((provider) => provider.revokesWhenWider === true).map((provider) => provider.id)).toEqual(["slack"]);
  });

  it("says a lapsed account only leaves the list: there is no access left to take back", () => {
    const body = disconnectWords({ ...YOU, lapsed: true }, GMAIL, "Sylo").body;
    expect(body).toBe(
      "This account already needs connecting again, so Sylo can’t use it. Disconnecting removes it from this list. This can’t be undone: to use the account again, you connect it again.",
    );
    expect(body).not.toMatch(/asks Google/);
  });

  it("is final in every wording: none offers a way back but connecting again", () => {
    for (const lapsed of [false, true]) {
      for (const provider of [GMAIL, { ...GMAIL, revokes: false }, SLACK, undefined]) {
        const { body } = disconnectWords({ ...YOU, lapsed }, provider, "Sylo");
        expect(body).toContain("This can’t be undone");
        expect(body).not.toMatch(/undo it|for a few seconds/i);
      }
    }
  });
});

describe("how a connection that failed is told", () => {
  // Every refusal once read "Couldn’t connect. Try again." though trying again changed nothing.
  it("says what the edge refused, and how long to wait where waiting helps, instead of one line for all", () => {
    const limit = endWords({ kind: "failed", code: "limit_reached" }, "Google");
    expect(limit).toMatchObject({ again: true, tone: "danger" });
    expect(limit.text).toBe("Too much going on just now, so nothing was connected. Try again in a little while.");
    expect(endWords({ kind: "failed", code: "level_not_offered" }, "Google")).toMatchObject({ text: "This can’t be connected from here yet.", again: false });
    expect(endWords({ kind: "failed", code: "anything" }, "Google").text).toBe("Couldn’t connect. Try again.");
    // a connector that cannot narrow a grant (Slack): the person is told nothing is connected and what to do, not the generic line
    const wider = endWords({ kind: "failed", code: "grant_wider" }, "Slack");
    expect(wider).toMatchObject({ again: true, tone: "danger" });
    expect(wider.text).toBe(
      "Nothing is connected. Slack still held the wider access you gave it before, so that access was ended. Connect again at the level you want.",
    );
    expect(tellEnd("Slack", { kind: "failed", code: "grant_wider" }, "Slack").words).toBe(wider.text);
    // where the provider's page names Composio, the line says that ending the access also ended other products connected through it
    expect(endWords({ kind: "failed", code: "grant_wider" }, "Slack", ["read", "act"], true).text).toBe(
      "Nothing is connected. Slack still held the wider access you gave it before, so that access was ended, and with it the access of any other product you connected through Composio. Connect again at the level you want.",
    );
    // a kind of access Sylo cannot use (an older edge also sends this for a grant wider than the level): Slack keeps it until it is ended there, so nothing says to try later
    const beyond = endWords({ kind: "failed", code: "grant_beyond" }, "Slack", ["read", "act"]);
    expect(beyond).toMatchObject({ again: true, tone: "danger" });
    expect(beyond.text).toBe(
      "Nothing is connected. Slack gave a kind of access that can’t be used here. End the access in Slack’s own settings, then connect again.",
    );
    expect(beyond.text).not.toMatch(/later|try again/i);
    expect(tellEnd("Slack", { kind: "failed", code: "grant_beyond" }, "Slack").words).toBe(beyond.text);
    // a grant that went beyond the level but is held by another level's table: that level is named, as the sheet names it
    const fits = endWords({ kind: "failed", code: "grant_fits_act" }, "Slack", ["read", "act"]);
    expect(fits).toMatchObject({ again: true, tone: "danger" });
    expect(fits.text).toBe(
      "Nothing is connected. What Slack allowed went beyond the level you chose, and it fits Read and act. Connect at Read and act, or end the access in Slack’s own settings and connect again.",
    );
    expect(fits.text).not.toMatch(/later/i);
    expect(tellEnd("Slack", { kind: "failed", code: "grant_fits_act" }, "Slack", ["read", "act"]).words).toBe(fits.text);
    expect(endWords({ kind: "failed", code: "grant_fits_draft" }, "Notion", ["read", "draft"]).text).toContain("fits Read and write.");
    // where the provider's page names Composio, what the person finds in the provider's own settings is said, and that ending it there ends other products too
    const listed = " Slack lists the app there as Composio, and ending it also ends the access of any other product you connected through Composio.";
    expect(endWords({ kind: "failed", code: "grant_beyond" }, "Slack", ["read", "act"], true).text).toBe(`${beyond.text}${listed}`);
    expect(endWords({ kind: "failed", code: "grant_fits_act" }, "Slack", ["read", "act"], true).text).toBe(`${fits.text}${listed}`);
    expect(tellEnd("Slack", { kind: "failed", code: "grant_fits_act" }, "Slack", ["read", "act"], true).words).toBe(`${fits.text}${listed}`);
    // a code that names no level of ours is the generic line
    expect(endWords({ kind: "failed", code: "grant_fits_everything" }, "Slack").text).toBe("Couldn’t connect. Try again.");
    expect(tellEnd("Gmail", { kind: "failed", code: "limit_reached" }, "Google").words).toContain("a little while");
    expect(tellEnd("Gmail", { kind: "failed", code: "anything" }, "Google").words).toBe("Couldn’t connect Gmail. Try again.");
  });
});

describe("Featured and search on the Available tab", () => {
  const offered = offeredProviders(DEV_OFFERED);
  const state = (accounts: ConnectorsState["accounts"]): ConnectorsState => ({
    status: "ready",
    providers: offered,
    accounts,
    attempt: undefined,
    ended: undefined,
    removals: {},
  });

  it("features three connectors with no account, from the offered providers by the rank their look gives, each card the row's own words", () => {
    const view = connectorsView(state([]));
    expect(view.featured).toHaveLength(FEATURED);
    expect(view.featured.map((r) => r.provider)).toEqual(["google-drive", "google-calendar", "slack"]);
    expect(view.featured[0]).toMatchObject({
      name: "Google Drive",
      line: "Files in your Google Drive",
      action: "Connect",
      label: "Connect Google Drive, Files in your Google Drive",
    });
    // the card is the row of the same connector: nothing is said on a card that its row doesn't say
    const rows = view.available.flatMap((section) => section.rows);
    for (const card of view.featured) expect(rows.find((r) => r.provider === card.provider)).toEqual(card);
  });

  it("moves on to the next ranked connector once one is connected, and never features one that has an account", () => {
    const calendar = account("conn-cal", "google-calendar", "you@example.com", { connectedAt: 2 });
    const drive = account("conn-drive", "google-drive", "you@example.com", { connectedAt: 3 });
    const view = connectorsView(state([calendar, drive]));
    expect(view.featured.map((r) => r.provider)).toEqual(["slack", "notion", "github"]);
  });

  it("features only the providers this build offers, and fewer than three when fewer are left", () => {
    const only = offered.filter((p) => p.id === "google-docs" || p.id === "github" || p.id === "gmail");
    const view = connectorsView({ ...state([]), providers: only });
    // Gmail and Google Docs have no rank: only GitHub is featured
    expect(view.featured.map((r) => r.provider)).toEqual(["github"]);
    expect(connectorsView({ ...state([]), providers: [] }).featured).toEqual([]);
  });

  it("keeps what matches in each tab: a name, what it covers, or its group", () => {
    const github = account("g", "github", "GitHub", { backend: "composio" });
    const you = account("conn-you", "gmail", "you@example.com");
    const all = state([you, github]);
    expect(connectorsView(all, "git").available.map((s) => s.rows.map((r) => r.name))).toEqual([["GitHub"]]);
    expect(connectorsView(all, "git").connected.map((r) => r.name)).toEqual(["GitHub"]);
    // what it covers
    expect(connectorsView(all, "spreadsheets").available[0]?.rows.map((r) => r.name)).toEqual(["Google Sheets"]);
    // its group
    expect(connectorsView(all, "email").available.map((s) => [s.title, s.rows.map((r) => r.name)])).toEqual([["Email", ["Gmail", "Outlook"]]]);
    expect(connectorsView(all, "email").connected.map((r) => r.name)).toEqual(["Gmail"]);
    // every word has to match, in any order, ignoring case and accents
    expect(connectorsView(all, "DRIVE  google").available[0]?.rows.map((r) => r.name)).toEqual(["Google Drive"]);
    expect(connectorsView(all, "café").available).toEqual([]);
  });

  it("says when a search kept nothing on a tab, and shows no Featured while searching", () => {
    const you = account("conn-you", "gmail", "you@example.com");
    const view = connectorsView(state([you]), "zzz");
    expect(view.search).toEqual({ query: "zzz", none: { available: true, connected: true } });
    expect(view.featured).toEqual([]);
    // a search that keeps something on one tab only
    expect(connectorsView(state([you]), "outlook").search.none).toEqual({ available: false, connected: true });
    // no search: nothing is said to be missing, even with nothing connected
    expect(connectorsView(state([])).search).toEqual({ query: "", none: { available: false, connected: false } });
    expect(connectorsView(state([]), "  ").featured).toHaveLength(FEATURED);
  });

  it("matches nothing typed as everything", () => {
    expect(matchesSearch("", "Gmail")).toBe(true);
    expect(matchesSearch("   ", "Gmail")).toBe(true);
    expect(matchesSearch("mail", "Gmail", "Email")).toBe(true);
    expect(matchesSearch("calendar mail", "Gmail", "Email")).toBe(false);
  });

  it("says what nothing connected means, and what a search that kept nothing means, without the word for what your Sylo is", () => {
    expect(emptyConnectedWords("your Sylo")).toEqual({
      title: "Nothing is connected yet",
      line: "Connect an app and your Sylo can use it when you ask.",
      action: "See what’s available",
    });
    expect(noMatchWords("  zzz ")).toMatchObject({ title: "No connectors match “zzz”", action: "Clear search" });
  });
});

describe("the words under the list", () => {
  it("say, with nothing connected, how a connection starts and that nothing is sent without a yes, and nothing about removing an account", () => {
    const empty = connectorsNote("Sylo", true);
    expect(empty).toBe("Sylo never sees your passwords: you sign in on each app’s own page. It sends nothing until you say yes in Chat.");
    expect(empty).not.toMatch(/No accounts|disconnect|Permissions/);
  });

  it("say that your Sylo uses each app only as allowed, that a send waits for a yes in Chat, that it never sees a password and that an account is removed here", () => {
    expect(connectorsNote("Sylo", false)).toBe(
      "Sylo uses each app only as you allowed, and sends nothing until you say yes in Chat. Sylo never sees your passwords. Change what it may do under an account’s Permissions, or disconnect it here to remove it.",
    );
  });

  it("speak of every kind of connector, not only mail: the list holds files, documents, to-dos, calendars and GitHub too", () => {
    for (const note of [connectorsNote("Sylo", false), connectorsNote("Sylo", false, true), connectorsNote("Sylo", true)]) {
      expect(note).not.toMatch(/\b(reads|drafts|mail|email|inbox)\b/i);
    }
  });
});

describe("who receives what, once an account is connected", () => {
  it("the list names the mail your Sylo reads, for the one company that gets what it reads, and says the access itself is never sent", () => {
    const lines = AI_RECIPIENTS.filter((r) => r.fromAccounts !== undefined);
    expect(lines.map((r) => r.id)).toEqual(["openrouter"]);
    // docs/specs/connectors/v1.md, rule 29: a search lists messages, a read opens one
    expect(lines[0]?.fromAccounts).toBe(
      "With an email account you connected, it also gets what Sylo reads there for you: the emails a search lists, and the ones it opens. The access to the account itself is never sent.",
    );
  });

  it("the connect sheet says the same before a mailbox is connected", () => {
    expect(connectWords(GMAIL, "Sylo").small).toContain("What Sylo reads in the account is sent to the same companies as your messages");
  });
});

/** The dev states where your Sylo offers its launch set, which names providers beyond this build's own table. */
const OFFERING: readonly DevState[] = [
  "offered",
  "many",
  "composio",
  "composio-lapsed",
  "catalogue",
  "catalogue-none",
  "twins",
  "wider",
  "browser",
  "browser-empty",
  "browser-pending",
  "browser-waiting",
];
/** The names of the connectors your Sylo offers there: product names, which may hold any word. */
const NAMES = new RegExp(`\\b(?:${DEV_OFFERED.map((c) => c.name).join("|")})\\b`, "g");

/** Every sentence the screens can say, over every dev state and every way a connection or a disconnect ends. */
/** Every string of the Composio step, its facts flattened. */
function introWords(provider: ConnectorProvider): string[] {
  const intro = composioIntroWords(provider, "your Sylo");
  return intro ? [intro.title, ...intro.facts.map((fact) => fact.text), intro.named ?? "", intro.go, intro.cancel] : [];
}

/** Every word a provider's detail says, for each provider the state lists or holds an account of. */
function detailWords(state: ConnectorsState): string[] {
  const ids = new Set([...state.providers.map((p) => p.id), ...state.accounts.map((a) => a.provider)]);
  return [...ids].flatMap((id) => {
    const detail = connectorDetail(state, id);
    return [
      detail.name,
      detail.covers,
      detail.status,
      detail.add?.label ?? "",
      detail.add?.note ?? "",
      detail.add?.name ?? "",
      ...detail.accounts.flatMap((a) => [a.line, a.label]),
    ];
  });
}

function everything(states: readonly DevState[] = DEV_STATES): string[] {
  const said: string[] = [];
  for (const state of states) {
    const { core, start } = devCore(state);
    const source = new LiveConnectors(core, tableProviders(PROVIDERS));
    start?.(source);
    const view = connectorsView(source.getState());
    said.push(
      view.notice?.text ?? "",
      view.live,
      ...view.available.flatMap((s) => [s.title, ...s.rows.flatMap((r) => [r.line, r.label, r.title])]),
      ...view.connected.flatMap((r) => [r.line, r.label, r.title]),
      ...view.accounts.flatMap((r) => [r.line, r.label, r.name]),
      ...detailWords(source.getState()),
    );
  }
  const ends = [
    { kind: "connected", connection: "c", level: "read", asked: "act" },
    { kind: "connected", connection: "c", level: "act", asked: "act" },
    { kind: "declined" },
    { kind: "cancelled" },
    { kind: "expired" },
    { kind: "failed", code: "scopes_missing" },
    { kind: "failed", code: "wrong_redirect" },
    { kind: "failed", code: "anything" },
    { kind: "failed", code: "limit_reached" },
    { kind: "failed", code: "grant_wider" },
    { kind: "failed", code: "grant_beyond" },
    { kind: "failed", code: "grant_fits_draft" },
    { kind: "failed", code: "grant_fits_act" },
    { kind: "failed", code: "level_not_offered" },
  ] as const;
  for (const end of ends) said.push(endWords(end, "Google").text, tellEnd("Gmail", end, "Google").words);
  for (const end of ["removed", "failed", "unsure"] as const) said.push(tellRemoval("Gmail", end).words);
  for (const phase of ["preparing", "consent", "connecting"] as const) said.push(phaseWords(phase, "Google"));
  for (const mail of [true, false]) {
    for (const level of LEVELS) said.push(levelChoice(level, mail).title, levelChoice(level, mail).line ?? "");
  }
  said.push(...Object.values(connectWords(GMAIL, "your Sylo")), ...Object.values(connectWords(GMAIL, "your Sylo", YOU)));
  const pick = mailboxPickWords(mailboxes(tableProviders(PROVIDERS)), "your Sylo");
  said.push(pick.title, pick.lede, pick.hint, pick.cancel, ...pick.rows.flatMap((row) => [row.name, row.covers, row.label]));
  for (const provider of [GMAIL, { ...GMAIL, revokes: false }, undefined]) {
    said.push(
      ...Object.values(disconnectWords(YOU, provider, "your Sylo")),
      ...Object.values(disconnectWords({ ...YOU, lapsed: true }, provider, "your Sylo")),
    );
  }
  for (const reach of ["none", "read", "act", "beyond"] as const) {
    said.push(...Object.values(disconnectWords({ ...SLACK_READ, reach }, SLACK, "your Sylo")));
  }
  for (const code of ["grant_beyond", "grant_fits_act"]) {
    said.push(endWords({ kind: "failed", code }, "Slack", ["read", "act"], true).text);
  }
  said.push(connectorsNote("Your Sylo", true), connectorsNote("Your Sylo", false));
  said.push(...Object.values(emptyConnectedWords("your Sylo")), ...Object.values(noMatchWords("drive")));
  if (states.some((state) => OFFERING.includes(state))) {
    for (const provider of offeredProviders(DEV_OFFERED)) {
      said.push(...Object.values(connectWords(provider, "your Sylo")), ...introWords(provider));
    }
  }
  return said.filter((words) => words !== "");
}

describe("accounts that share a label", () => {
  it("are told apart by a number in the order they were connected, in the state the screens read and in each row's words", () => {
    const { core } = devCore("twins");
    const source = new LiveConnectors(core, tableProviders(PROVIDERS));
    expect(source.getState().accounts.map((a) => [a.id, a.label])).toEqual([
      ["dev-twin-a", "GitHub #1"],
      ["dev-twin-b", "GitHub #2"],
    ]);
    const rows = connectorsView(source.getState()).accounts.flatMap((row) => [row.line, row.label, row.address]);
    expect(rows.some((words) => words.includes("GitHub #1"))).toBe(true);
    expect(rows.some((words) => words.includes("GitHub #2"))).toBe(true);
  });
});

describe("the copy", () => {
  const said = everything();

  it("uses none of the words the app doesn't: no kind of software, no errand called by another name, nothing of a preview", () => {
    expect(said.length).toBeGreaterThan(120);
    for (const words of said.map((w) => w.replace(NAMES, ""))) {
      // the copy lint's words (tools/src/lint-copy.ts), and the ones a live build must not show
      expect(words, words).not.toMatch(/\b(?:agents?|assistants?|chatbots?|bots?|ais?|machines?|tasks?|prototype|preview|sample|stand-in|soon)\b/i);
      expect(words, words).not.toMatch(/—/);
    }
  });

  it("claims nothing this stack doesn't do: no pod, no texts or calls, no provider this build can't connect", () => {
    for (const words of said) {
      expect(words, words).not.toMatch(/\b(?:pod|texts?|calls?|contacts)\b/i);
    }
    // until your Sylo offers more, only this build's own table is named: Gmail, Google Calendar, Outlook and Notion
    for (const words of everything(DEV_STATES.filter((state) => !OFFERING.includes(state)))) {
      expect(words, words).not.toMatch(/\b(?:dropbox|todoist|github|onedrive)\b/i);
    }
  });

  it("never says a send goes without the person's yes", () => {
    // the sheet's choice is a name and its line, read together: the line carries the yes
    const choice = levelChoice("act");
    expect(choice.line).toContain("only after your yes in Chat");
    // a level's name (the sheet's choice, an account's row) is a name: the sheet's line beside it carries the yes
    const rowWords = ["Read and send", choice.title];
    for (const words of said.filter((w) => /\bsends?\b/i.test(w) && !rowWords.some((row) => w === row || w.endsWith(`. ${row}`)))) {
      expect(words, words).toMatch(/your yes|you say yes|for you to send/);
    }
  });
});

describe("a connection that waits on the provider's page", () => {
  const ready = (attempt: ConnectorsState["attempt"], more: Partial<ConnectorsState> = {}): ConnectorsState => ({
    status: "ready",
    providers: tableProviders(PROVIDERS),
    accounts: [],
    attempt,
    ended: undefined,
    removals: {},
    ...more,
  });
  const row = (state: ConnectorsState, id: string) =>
    connectorsView(state)
      .available.flatMap((s) => s.rows)
      .find((r) => r.provider === id);

  it("holds nothing back once the provider's page is known: only getting ready, or no way to connect at all, does", () => {
    expect(holding(ready({ provider: "gmail", phase: "preparing" }))).toBe(true);
    expect(holding(ready({ provider: "gmail", phase: "consent" }))).toBe(false);
    expect(holding(ready({ provider: "gmail", phase: "connecting" }))).toBe(false);
    expect(holding(ready(undefined))).toBe(false);
    expect(holding({ ...ready(undefined), status: "off" })).toBe(true);
  });

  it("offers Cancel on its own row from the page's phase on, and leaves every other row pressable", () => {
    for (const phase of ["consent", "connecting"] as const) {
      const state = ready({ provider: "gmail", phase });
      expect(row(state, "gmail")).toMatchObject({ state: "busy", cancel: true });
      expect(row(state, "outlook")).toMatchObject({ state: "idle", cancel: false });
      expect(row(state, "notion")).toMatchObject({ state: "idle", cancel: false });
    }
    const preparing = ready({ provider: "gmail", phase: "preparing" });
    expect(row(preparing, "gmail")).toMatchObject({ state: "busy", cancel: false });
    expect(row(preparing, "outlook")).toMatchObject({ state: "waiting" });
  });

  it("leaves a lapsed account's Connect again pressable while another connection waits on its page", () => {
    const lapsed = ready({ provider: "outlook", phase: "consent" }, { accounts: [{ ...YOU, lapsed: true }] });
    expect(connectorsView(lapsed).accounts[0]).toMatchObject({ reconnect: true, waiting: false });
    const preparing = ready({ provider: "outlook", phase: "preparing" }, { accounts: [{ ...YOU, lapsed: true }] });
    expect(connectorsView(preparing).accounts[0]).toMatchObject({ waiting: true });
  });

  it("says in plain words that no browser opened, and offers Try again", () => {
    const end = { kind: "failed", code: "browser_unopened" } as const;
    expect(endWords(end, "Google")).toEqual({ text: "Couldn’t open your browser. Try again.", tone: "danger", again: true });
    expect(tellEnd("Gmail", end, "Google")).toEqual({ words: "Couldn’t open your browser. Try again.", tone: "bad" });
    expect(row(ready(undefined, { ended: { provider: "gmail", end } }), "gmail")).toMatchObject({ action: "Try again", tone: "danger" });
  });
});

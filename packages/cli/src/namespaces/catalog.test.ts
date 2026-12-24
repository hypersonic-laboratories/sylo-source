import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { checkFlagSchema, flagJsonSchema } from "../flag-schema.ts";
import { help } from "../help.ts";
import { browserCommandLine, ownedNamespaces, syloCommandLine } from "./catalog.ts";
import { APPS_COMMAND_LINE, COMMAND_LINE, MAC_COMMAND_LINE } from "./session.fixture.ts";

describe("the catalogue", () => {
  test("offers calc run only where the host has the sandbox, and then says so in the index", () => {
    const without = syloCommandLine({ testActions: false });
    const withRun = syloCommandLine({ testActions: false, sandbox: true });
    expect(without.catalog.actions.filter((action) => action.namespace === "calc").map((action) => action.action)).toEqual(["eval"]);
    expect(withRun.catalog.actions.filter((action) => action.namespace === "calc").map((action) => action.action)).toEqual(["eval", "run"]);
    expect(without.index()).toContain("  calc: Sums.\n");
    expect(withRun.index()).toContain("  calc: Sums and code.\n");
    expect(
      withRun
        .index()
        .split("\n")
        .filter((line) => !without.index().includes(line)),
    ).toEqual(["  calc: Sums and code."]);
  });

  test("builds with and without the test actions, so every definition and example passes the spec's checks", () => {
    expect(syloCommandLine({ testActions: false }).catalog.namespaces.map((namespace) => namespace.name)).toEqual([
      "about",
      "app",
      "calc",
      "calendar",
      "call",
      "chat",
      "computer",
      "details",
      "doc",
      "feed",
      "files",
      "image",
      "journal",
      "mail",
      "note",
      "page",
      "people",
      "remind",
      "schedule",
      "skill",
      "task",
      "time",
      "todo",
      "ui",
      "vault",
      "video",
      "weather",
      "web",
    ]);
    expect(COMMAND_LINE.catalog.actions.map((action) => `${action.namespace} ${action.action} [${action.gate}]`)).toEqual([
      "about show [read]",
      "app search [read]",
      "app help [read]",
      "app run [read]",
      "app draft [write]",
      "app act [consequential]",
      "calc eval [read]",
      "calc run [read]",
      "calendar list [read]",
      "calendar read [read]",
      "calendar add [consequential]",
      "calendar change [consequential]",
      "calendar cancel [consequential]",
      "call start [consequential]",
      "call get [read]",
      "chat react [write]",
      "chat reply [read]",
      "chat act [write]",
      "chat skip [write]",
      "chat file [read]",
      "chat ask [write]",
      "computer run [write]",
      "computer exec [write]",
      "computer jobs [write]",
      "computer read [write]",
      "computer write [write]",
      "computer edit [write]",
      "computer files [write]",
      "computer mcp [write]",
      "computer land [write]",
      "details add [write]",
      "details list [read]",
      "details remove [write]",
      "doc list [read]",
      "doc read [read]",
      "doc write [write]",
      "doc show [read]",
      "doc delete [write]",
      "feed brief [read]",
      "feed brief-set [write]",
      "feed list [read]",
      "feed post [write]",
      "feed delete [write]",
      "feed refresh [write]",
      "files list [read]",
      "files read [read]",
      "files info [read]",
      "files save [write]",
      "files move [write]",
      "files trash [write]",
      "files usage [read]",
      "image make [write]",
      "journal day [read]",
      "journal list [read]",
      "journal summary [read]",
      "mail search [read]",
      "mail count [read]",
      "mail read [read]",
      "mail draft [write]",
      "mail send [consequential]",
      "mail tidy [write]",
      "mail filter [write]",
      "note add [write]",
      "note list [read]",
      "note search [read]",
      "note remove [write]",
      "note forget [write]",
      "note subjects [read]",
      "page list [read]",
      "page read [read]",
      "page write [write]",
      "page correct [write]",
      "page forget [write]",
      "people list [read]",
      "people tell [write]",
      "people ask [write]",
      "people inbox [read]",
      "people withdraw [write]",
      "remind add [write]",
      "remind list [read]",
      "remind change [write]",
      "remind cancel [write]",
      "schedule create [write]",
      "schedule list [read]",
      "schedule update [write]",
      "schedule cancel [write]",
      "schedule pause [write]",
      "schedule resume [write]",
      "schedule run [write]",
      "skill search [read]",
      "skill read [read]",
      "skill inspect [read]",
      "skill save [write]",
      "task start [write]",
      "task steer [write]",
      "task cancel [write]",
      "task peek [read]",
      "task read [read]",
      "task windows [read]",
      "task look [read]",
      "task ask [write]",
      "task step [write]",
      "task finish [write]",
      "time now [read]",
      "time set [write]",
      "todo add [write]",
      "todo list [read]",
      "todo done [write]",
      "todo remove [write]",
      "todo undo [write]",
      "ui show [read]",
      "ui ask [read]",
      "vault login-add [write]",
      "vault login-edit [write]",
      "vault card-add [write]",
      "vault card-edit [write]",
      "vault details-ask [write]",
      "vault autonomy [write]",
      "video make [write]",
      "weather forecast [read]",
      "web search [read]",
      "web read [read]",
      "test send [consequential]",
    ]);
  });

  test("offers sylo mac only when asked to, beside everything else and changing none of it", () => {
    const names = (options: Parameters<typeof syloCommandLine>[0]) => syloCommandLine(options).catalog.namespaces.map((namespace) => namespace.name);
    expect(names({ testActions: false, hands: false })).toEqual([
      "about",
      "app",
      "calc",
      "calendar",
      "call",
      "chat",
      "computer",
      "details",
      "doc",
      "feed",
      "files",
      "image",
      "journal",
      "mail",
      "note",
      "page",
      "people",
      "remind",
      "schedule",
      "skill",
      "task",
      "time",
      "todo",
      "ui",
      "vault",
      "video",
      "weather",
      "web",
    ]);
    expect(names({ testActions: false, hands: true })).toEqual([
      "about",
      "app",
      "calc",
      "calendar",
      "call",
      "chat",
      "computer",
      "details",
      "doc",
      "feed",
      "files",
      "image",
      "journal",
      "mail",
      "note",
      "page",
      "people",
      "remind",
      "schedule",
      "skill",
      "task",
      "time",
      "todo",
      "ui",
      "vault",
      "video",
      "weather",
      "web",
      "mac",
    ]);
    expect(names({ testActions: true, hands: true })).toEqual([
      "about",
      "app",
      "calc",
      "calendar",
      "call",
      "chat",
      "computer",
      "details",
      "doc",
      "feed",
      "files",
      "image",
      "journal",
      "mail",
      "note",
      "page",
      "people",
      "remind",
      "schedule",
      "skill",
      "task",
      "time",
      "todo",
      "ui",
      "vault",
      "video",
      "weather",
      "web",
      "mac",
      "test",
    ]);
    const others = MAC_COMMAND_LINE.catalog.actions.filter((action) => action.namespace !== "mac");
    expect(others).toEqual(COMMAND_LINE.catalog.actions);
    expect(MAC_COMMAND_LINE.catalog.actions.flatMap((action) => (action.namespace === "mac" ? [`${action.action} [${action.gate}]`] : []))).toEqual([
      "status [read]",
      "use [read]",
      "wait [read]",
      "look [read]",
      "click [consequential]",
      "type [consequential]",
      "key [consequential]",
      "scroll [consequential]",
      "open [consequential]",
      "menu [consequential]",
      "notes-search [read]",
      "notes-read [read]",
      "notes-add [consequential]",
      "notes-append [consequential]",
      "notes-delete [consequential]",
      "calendar-list [read]",
      "calendar-add [consequential]",
      "calendar-change [consequential]",
      "calendar-delete [consequential]",
      "app-launch [consequential]",
      "software-check [read]",
      "software-install [consequential]",
      "software-install-file [consequential]",
      "files-list [read]",
      "files-find [read]",
      "files-read [read]",
      "files-share [write]",
      "files-write [consequential]",
      "files-move [consequential]",
      "files-folder [consequential]",
      "files-trash [consequential]",
      "code-exec [consequential]",
      "obsidian-vaults [read]",
      "obsidian-search [read]",
      "obsidian-read [read]",
      "obsidian-write [write]",
      "mail-search [read]",
      "mail-read [read]",
      "mail-draft [consequential]",
      "mail-send [consequential]",
      "messages-chats [read]",
      "messages-read [read]",
      "messages-open [consequential]",
      "messages-send [consequential]",
      "contacts-find [read]",
      "contacts-export [read]",
      "whatsapp-open [consequential]",
      "whatsapp-send [consequential]",
    ]);
  });

  test("gives every model a flag schema it accepts", () => {
    for (const action of APPS_COMMAND_LINE.catalog.actions) {
      expect(checkFlagSchema(flagJsonSchema(action)), `${action.namespace} ${action.action}`).toEqual({ ok: true });
    }
  });

  // The index sits in every prompt, so it counts toward the prefix budget: raise this only with a measurement of the whole prefix. With
  // `calendar`, `app` and `files`, the largest prefix measured 7619 of its 8100 tokens (re-measure after raising this).
  test("names every action of todo in its line of the index, so no manual is read in the middle of a reply to find them", () => {
    const todo = ownedNamespaces({ testActions: false }).find(({ namespace }) => namespace.definition.name === "todo")?.namespace;
    expect(todo).toBeDefined();
    const words = new Set(todo?.definition.summary.split(/[^a-z]+/u));
    expect((todo?.commands ?? []).map((command) => command.definition.action).filter((action) => !words.has(action))).toEqual([]);
  });

  test("keeps the index small", () => {
    expect(COMMAND_LINE.index().length).toBeLessThanOrEqual(1330);
    expect(MAC_COMMAND_LINE.index().length).toBeLessThanOrEqual(1440);
    expect(APPS_COMMAND_LINE.index().length).toBeLessThanOrEqual(1500);
  });

  test("adds one line to the index for a person who added Remote, the summary rule 186 gives", () => {
    const plain = MAC_COMMAND_LINE.index().split("\n");
    const added = APPS_COMMAND_LINE.index()
      .split("\n")
      .filter((line) => !plain.includes(line));
    expect(added).toEqual(["  remote: Their coding sessions: list finds, send asks, read."]);
    const others = APPS_COMMAND_LINE.catalog.actions.filter((action) => action.namespace !== "remote");
    expect(others).toEqual(MAC_COMMAND_LINE.catalog.actions);
    expect(APPS_COMMAND_LINE.catalog.actions.flatMap((action) => (action.namespace === "remote" ? [`${action.action} [${action.gate}]`] : []))).toEqual([
      "list [read]",
      "status [read]",
      "read [read]",
      "search [read]",
      "send [consequential]",
      "resume [consequential]",
      "start [consequential]",
      "interrupt [consequential]",
      "stop [consequential]",
      "answer [consequential]",
      "mark [write]",
    ]);
  });

  test("lets provoked work make only the three actions that take power away from a coding run, and the answer allows only in the lab (pins `stops`)", () => {
    const actions = APPS_COMMAND_LINE.catalog.actions;
    expect(actions.filter((action) => action.stops === true).map((action) => `${action.namespace} ${action.action}`)).toEqual([
      "remote interrupt",
      "remote stop",
      "remote answer",
    ]);
    // none of them starts or sends anything: no flag of theirs carries words, a mode or a folder; only the answer may say yes, and only in the lab
    for (const name of ["interrupt", "stop", "answer"]) {
      const flags = actions.find((action) => action.namespace === "remote" && action.action === name)?.flags?.map((flag) => flag.name) ?? [];
      expect(flags.filter((flag) => !["session", "request", "deny", ...(name === "answer" ? ["allow"] : [])].includes(flag))).toEqual([]);
      expect(flags.includes("allow")).toBe(name === "answer");
    }
  });

  test("gives every action of an app's namespace its says, and no other action one (commands spec, rule 170; apps spec, rule 10)", () => {
    for (const action of APPS_COMMAND_LINE.catalog.actions) {
      expect(action.says !== undefined, `${action.namespace} ${action.action}`).toBe(action.namespace === "remote");
    }
    // The model never reads it: it is in no help page and no schema.
    for (const action of APPS_COMMAND_LINE.catalog.actions.filter((each) => each.says !== undefined)) {
      const page = help(APPS_COMMAND_LINE.catalog, [action.namespace, action.action]);
      expect(page.ok && page.text.includes(action.says ?? "")).toBe(false);
      expect(JSON.stringify(flagJsonSchema(action))).not.toContain(action.says ?? "");
    }
    expect(APPS_COMMAND_LINE.index()).not.toContain("See every coding session");
  });

  test("adds one line to the index for a person who has linked a Mac", () => {
    const plain = COMMAND_LINE.index().split("\n");
    const added = MAC_COMMAND_LINE.index()
      .split("\n")
      .filter((line) => !plain.includes(line));
    expect(added).toEqual(["  mac: Their Mac: apps, files, code, Obsidian."]);
    expect(MAC_COMMAND_LINE.index().split("\n")).toHaveLength(plain.length + 1);
  });

  test("lists its namespaces in the index", () => {
    expect(COMMAND_LINE.index()).toMatchInlineSnapshot(`
      "Usage: sylo <namespace> <action> [--flag value ...]
      sylo help <namespace> lists actions and flags; a wrong call shows the manual.
      Consequential actions run only after their manual was read in the same run.

      Namespaces:
        about: This app, what you can do.
        app: Their connected apps; sylo app search finds actions.
        calc: Sums and code.
        calendar: Events.
        call: Phone a business.
        chat: React or reply.
        computer: Sylo's own computer, the default for code: run, read, write, edit.
        details: Their emails, phones, addresses, ids.
        doc: Documents you write.
        feed: Their daily feed.
        files: Their files.
        image: Make pictures.
        journal: What they did, by day.
        mail: Email.
        note: Their notes.
        page: Mepedia pages from the notes.
        people: Contacts: tell, ask, what they sent.
        remind: At a time, when asked.
        schedule: Routines. Run: list, run --id.
        skill: Reviewed skills for a job.
        task: Background work, browsers too.
        test: Try approvals; reaches no one.
        time: Date and time; their zone.
        todo: To-dos: add/list/done/remove/undo.
        ui: Tables, choices, places, plans, drafts in a reply. Turn on location or notifications on their phone: ask --for.
        vault: Save a login or card, ask for form details, set autonomy.
        video: Make clips.
        weather: Forecasts.
        web: Search and read the web."
    `);
  });
});

describe("a browser task's command line", () => {
  const line = browserCommandLine();

  test("has sylo browser, the reads a task needs, asking the person and the page of reply blocks, and nothing that sends: it pays only with an approval", () => {
    expect(line.catalog.actions.map((action) => `${action.namespace} ${action.action} [${action.gate}]`)).toEqual([
      "browser open [write]",
      "browser observe [read]",
      "browser click [write]",
      "browser hover [write]",
      "browser look [read]",
      "browser drag [write]",
      "browser type [write]",
      "browser fill [write]",
      "browser signin [write]",
      "browser pay [consequential]",
      "browser upload [write]",
      "browser extract [read]",
      "browser keep [write]",
      "browser select [write]",
      "browser press [write]",
      "browser scroll [write]",
      "browser back [write]",
      "browser forward [write]",
      "browser reload [write]",
      "browser tabs [write]",
      "browser wait [read]",
      "browser act [write]",
      "calc eval [read]",
      "doc list [read]",
      "doc read [read]",
      "doc write [write]",
      "doc show [read]",
      "doc delete [write]",
      "task read [read]",
      "task ask [write]",
      "task step [write]",
      "task finish [write]",
      "details list [read]",
      "note search [read]",
      "note list [read]",
      "time now [read]",
      "ui show [read]",
      "ui ask [read]",
      "vault details-ask [write]",
      "web search [read]",
      "web read [read]",
    ]);
  });

  test("holds sylo doc, so a task asked for a document can keep it: the one place it can write, and nothing in the catalogue sends", () => {
    const docs = line.catalog.actions.filter((action) => action.namespace === "doc").map((action) => action.action);
    expect(docs).toEqual(["list", "read", "write", "show", "delete"]);
    expect(line.catalog.namespaces.map((each) => each.name)).toContain("doc");
    // not `computer files --doc`, which puts a document on the computer
    expect(line.catalog.namespaces.map((each) => each.name)).not.toContain("computer");
  });

  test("is the only command line with sylo browser", () => {
    for (const options of [{ testActions: true, hands: true }, { testActions: false }]) {
      expect(syloCommandLine(options).catalog.namespaces.map((namespace) => namespace.name)).not.toContain("browser");
    }
  });

  test("lists its own namespaces in its index", () => {
    expect(line.index().split("\n").slice(4)).toEqual([
      "Namespaces:",
      "  browser: The browser this task works in: open pages, look at them and act on them.",
      "  calc: Sums.",
      "  details: Their emails, phones, addresses, ids, to read.",
      "  doc: Documents you write.",
      "  note: Notes kept for the person, to read.",
      "  task: Ask them something, or show where you are.",
      "  time: Date and time.",
      "  ui: Tables, choices, places, plans, drafts in a reply. Turn on location or notifications on their phone: ask --for.",
      "  vault: Ask them to fill in the details a form needs.",
      "  web: Search and read the web.",
    ]);
  });

  test("gives every action a flag schema every model accepts", () => {
    for (const action of line.catalog.actions) {
      expect(checkFlagSchema(flagJsonSchema(action)), `${action.namespace} ${action.action}`).toEqual({ ok: true });
    }
  });
});

// Each page is what the model reads with sylo help <namespace> <action>; a change to one is a change to the prompt. Every action's page is pinned
// in __snapshots__/help/<namespace>/<action>.txt, which CI fails without; update an intended change with vitest -u.
describe("help pages", () => {
  const browsing = browserCommandLine().catalog;
  const actions = [...APPS_COMMAND_LINE.catalog.actions, ...browsing.actions.filter((action) => action.namespace === "browser")];

  test.for(actions.map((action) => [action.namespace, action.action] as const))("sylo help %s %s", async ([namespace, action]) => {
    const page = help(namespace === "browser" ? browsing : APPS_COMMAND_LINE.catalog, [namespace, action]);
    if (!page.ok) {
      throw new Error(page.code);
    }
    await expect(`${page.text}\n`).toMatchFileSnapshot(`./__snapshots__/help/${namespace}/${action}.txt`);
  });

  // join, since a recursive listing separates directories with a backslash on Windows.
  test("keeps no page for an action the catalogue doesn't have", () => {
    const pinned = readdirSync(new URL("./__snapshots__/help/", import.meta.url), { recursive: true, encoding: "utf8" }).filter((file) =>
      file.endsWith(".txt"),
    );
    const expected = new Set(actions.map((action) => join(action.namespace, `${action.action}.txt`)));
    expect(pinned.filter((file) => !expected.has(file))).toEqual([]);
  });
});

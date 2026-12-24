// The command line a deployment offers, and one run of it inside your Sylo's Durable Object on its own store: help, the time, a search through
// the adapter built from env, a page read through the guarded fetch, notes, and the test action's refusal. The network is mocked.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { ALL_COMMAND_CAPS } from "@sylo/cli/catalog";
import { help } from "@sylo/cli/help";
import { ManualsRead } from "@sylo/cli/run";
import { fixedClock, pageAt, recordingCards, type Web } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import type { KeepingRead } from "@sylo/loop/store";
import { type CommandLedger, syloAgentTool } from "@sylo/loop/sylo-tool";
import { type AppUse, readAppManifest } from "@sylo/protocol/client/hub-app";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Deployment } from "../env.ts";
import { searchFromEnv } from "../model/web-search.ts";
import { PlainStore } from "../plain-store.ts";
import { syloStub } from "../sylo.ts";
import { commandCapsFor, commandLineFor, followingRegistry, heldToChat, offersTestActions } from "./catalog.ts";
import { commandNotesOf, doContext, reactionContext } from "./context.ts";

/** The setting for what Sylo keeps while the person has set none: remembering, and nothing left out. */
const neverSet = async (): Promise<KeepingRead> => ({ state: "default" });

const NOW = Date.UTC(2026, 9, 6, 12, 0, 0);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the command line a deployment offers", () => {
  // The work ledger is the namespace of an account whose loop mode keeps one, and of no other: not of the default mode on staging or local, not of production.
  test.for<[Deployment | undefined, boolean | undefined, boolean]>([
    ["staging", undefined, false],
    ["local", false, false],
    ["staging", true, true],
    ["local", true, true],
    ["production", true, true],
    [undefined, true, false],
  ])("%s asked for the work ledger: %s, offers it: %s", ([deployment, ledger, offered]) => {
    const line = commandLineFor(deployment, { hands: false, ...(ledger === undefined ? {} : { ledger }) });
    expect(line.catalog.namespaces.some((namespace) => namespace.name === "ledger")).toBe(offered);
    expect(line.index().includes("ledger:")).toBe(offered);
  });

  // Pod bundles are the namespace of an account whose loop mode offers them, and of no other: not of the default mode on staging or local, not of production.
  test.for<[Deployment | undefined, boolean | undefined, boolean]>([
    ["staging", undefined, false],
    ["local", false, false],
    ["staging", true, true],
    ["local", true, true],
    ["production", true, true],
    [undefined, true, false],
  ])("%s asked for pod bundles: %s, offers them: %s", ([deployment, bundles, offered]) => {
    const line = commandLineFor(deployment, { hands: false, ...(bundles === undefined ? {} : { bundles }) });
    expect(line.catalog.namespaces.some((namespace) => namespace.name === "bundle")).toBe(offered);
    expect(line.index().includes("bundle:")).toBe(offered);
  });

  // `sylo chat threads` and `read` belong to an account whose main chat coordinates its side chats, on a deployment that honours modes: never the default mode's, never production's.
  test.for<[Deployment | undefined, boolean | undefined, boolean]>([
    ["staging", undefined, false],
    ["staging", false, false],
    ["staging", true, true],
    ["local", true, true],
    ["production", true, true],
    [undefined, true, false],
  ])("%s asked for the side chats: %s, offers them: %s", ([deployment, chats, offered]) => {
    const line = commandLineFor(deployment, { hands: false, ledger: true, ...(chats === undefined ? {} : { chats }) });
    const actions = line.catalog.actions.filter((each) => each.namespace === "chat").map((each) => each.action);
    expect(actions.includes("threads")).toBe(offered);
    expect(actions.includes("read")).toBe(offered);
    // Nor a help page: where they are not offered, `sylo help chat threads` is an unknown action and the chat page never names them.
    expect(help(line.catalog, ["chat", "threads"]).ok).toBe(offered);
    expect(help(line.catalog, ["chat", "read"]).ok).toBe(offered);
    const page = help(line.catalog, ["chat"]);
    expect(page.ok && /\bchat (threads|read)\b/.test(page.text)).toBe(offered);
  });

  // A home follows its account's environment there, so its lab has the ledger lab's words send it to, and a production home, or one with none, is offered none.
  test.for<[string | undefined, boolean | undefined, boolean]>([
    ["staging", true, true],
    ["local", true, true],
    ["staging", undefined, false],
    ["production", true, true],
    [undefined, true, false],
    ["preview", true, false],
  ])("a home on %s asked for the work ledger: %s, offers it: %s", ([homeEnvironment, ledger, offered]) => {
    const line = commandLineFor("home", { hands: false, signing: { HOME_ENVIRONMENT: homeEnvironment }, ...(ledger === undefined ? {} : { ledger }) });
    expect(line.catalog.namespaces.some((namespace) => namespace.name === "ledger")).toBe(offered);
    expect(line.index().includes("ledger:")).toBe(offered);
  });

  // The loop's own namespaces stand wherever the place is known (a deployment, or a home's account environment) and nowhere else.
  test.for<[Deployment | undefined, string | undefined, boolean]>([
    ["production", undefined, true],
    ["staging", undefined, true],
    ["local", undefined, true],
    [undefined, undefined, false],
    ["home", "production", true],
    ["home", "staging", true],
    ["home", undefined, false],
  ])("%s (a home on %s) offers the loop's namespaces: %s", ([deployment, homeEnvironment, offered]) => {
    const line = commandLineFor(deployment, { hands: false, ledger: true, bundles: true, chats: true, signing: { HOME_ENVIRONMENT: homeEnvironment } });
    for (const name of ["ledger", "bundle"]) {
      expect(line.catalog.namespaces.some((namespace) => namespace.name === name)).toBe(offered);
    }
    expect(help(line.catalog, ["chat", "threads"]).ok).toBe(offered);
    expect(commandCapsFor(deployment, { caps: ALL_COMMAND_CAPS, signing: { HOME_ENVIRONMENT: homeEnvironment } }) !== undefined).toBe(offered);
  });

  // `sylo calc run` is staging's and local's (`offersSandbox`): the index of a home, of production and of an unknown deployment leaves it out, and so is a host with no
  // sandbox bound (the lab prompt names `calc run` only where the index lists it: packages/loop prompt-namespaces.test.ts).
  test.for<[string, Deployment | undefined, Parameters<typeof commandLineFor>[1], boolean]>([
    ["staging, the sandbox bound", "staging", { hands: false }, true],
    ["local, the sandbox bound", "local", { hands: false }, true],
    ["staging, no sandbox bound", "staging", { hands: false, sandbox: false }, false],
    ["production", "production", { hands: false }, false],
    ["production, a sandbox asked for", "production", { hands: false, sandbox: true }, false],
    ["an unknown deployment", undefined, { hands: false, sandbox: true }, false],
    ["a home", "home", { hands: false }, false],
    ["a home on staging, a sandbox asked for", "home", { hands: false, signing: { HOME_ENVIRONMENT: "staging" }, sandbox: true }, false],
  ])("%s lists calc run: %s", ([, deployment, options, listed]) => {
    const line = commandLineFor(deployment, options);
    expect(line.catalog.actions.some((each) => each.namespace === "calc" && each.action === "run")).toBe(listed);
    expect(line.index().includes("\n  calc: Sums and code.\n")).toBe(listed);
    expect(line.index().includes("\n  calc: Sums.\n")).toBe(!listed);
  });

  test.for<[Deployment | undefined, boolean]>([
    ["local", true],
    ["staging", true],
    ["production", false],
    [undefined, false],
  ])("%s offers test actions: %s", ([deployment, offered]) => {
    expect(offersTestActions(deployment)).toBe(offered);
    const namespaces = commandLineFor(deployment).catalog.namespaces.map((namespace) => namespace.name);
    expect(namespaces).toEqual(
      offered
        ? [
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
            "test",
          ]
        : [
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
          ],
    );
  });
});

describe("the lab capabilities in the command line", () => {
  test.for<[Deployment | undefined, boolean]>([
    ["staging", true],
    ["local", true],
    ["production", true],
    [undefined, false],
  ])("%s asked for every capability: offers them: %s", ([deployment, offered]) => {
    expect(commandCapsFor(deployment, { caps: ALL_COMMAND_CAPS }) !== undefined).toBe(offered);
    // Whatever a deployment offers, the catalogue it builds names no capability's namespace of a mode that carries none.
    const asked = commandLineFor(deployment, { hands: false, ledger: true, caps: ALL_COMMAND_CAPS });
    const plain = commandLineFor(deployment, { hands: false, ledger: true });
    if (!offered) {
      expect(asked.index()).toBe(plain.index());
    }
    for (const name of ["map", "flight"]) {
      expect(
        asked.catalog.namespaces.some((namespace) => namespace.name === name),
        name,
      ).toBe(false);
    }
  });

  test("offers a home none unless its environment is known, and a mode with none offers none", () => {
    expect(commandCapsFor("home", { caps: ALL_COMMAND_CAPS, signing: { HOME_ENVIRONMENT: "production" } })).toBeDefined();
    expect(commandCapsFor("home", { caps: ALL_COMMAND_CAPS })).toBeUndefined();
    expect(commandCapsFor("staging", { caps: new Set() })).toBeUndefined();
    expect(commandCapsFor("staging", {})).toBeUndefined();
  });
});

describe("bundle apps in the command line", () => {
  const options = { hands: false, bundles: true } as const;
  const screenOnly = { id: "moodboard", title: "Moodboard", actions: [] };
  const withAction = { id: "habits", title: "Habits", actions: [{ name: "list", says: "Lists the habits.", kind: "read" as const, flags: [] }] };

  test("an app with no actions gets no namespace, and the line still builds", () => {
    const line = commandLineFor("staging", { ...options, podApps: [screenOnly, withAction] });
    const names = line.catalog.namespaces.map((each) => each.name);
    expect(names).toContain("habits");
    expect(names).not.toContain("moodboard");
  });

  test("a malformed entry is dropped and the good app beside it stays", () => {
    const malformed = { id: "broken", title: "Broken" } as unknown as typeof withAction;
    const names = commandLineFor("staging", { ...options, podApps: [malformed, withAction] }).catalog.namespaces.map((each) => each.name);
    expect(names).toContain("habits");
    expect(names).not.toContain("broken");
  });

  test("apps that break the line only together leave out the one that breaks it, and every other app stays", () => {
    const twin = { ...withAction, title: "Habits again" };
    const notes = { id: "notes", title: "Notes", actions: [{ name: "list", says: "Lists the notes.", kind: "read" as const, flags: [] }] };
    const names = commandLineFor("staging", { ...options, podApps: [withAction, twin, notes] }).catalog.namespaces.map((each) => each.name);
    expect(names.filter((name) => name === "habits")).toHaveLength(1);
    expect(names).toContain("notes");
  });

  test("a line whose only bundle app has no actions is the line without it", () => {
    expect(commandLineFor("staging", { ...options, podApps: [screenOnly] }).catalog.namespaces).toEqual(
      commandLineFor("staging", { ...options, podApps: [] }).catalog.namespaces,
    );
  });
});

describe("a command line that follows the registry", () => {
  const options = { hands: false, bundles: true } as const;
  const habits = { id: "habits", title: "Habits", actions: [{ name: "list", says: "Lists the habits.", kind: "read" as const, flags: [] }] };
  const context = { manuals: new ManualsRead(), ctx: {} as never, signal: new AbortController().signal };

  test("an action added after the first step is callable at the next step, and the line is rebuilt once for each move", async () => {
    let moves = 0;
    let installed: (typeof habits)[] = [];
    const rebuild = vi.fn(() => commandLineFor("staging", { ...options, podApps: installed }));
    const line = followingRegistry(rebuild(), rebuild, () => moves);
    rebuild.mockClear();
    const before = await executeTool(line, { command: "sylo habits list" }, context);
    expect(before.error).toBe("unknown_namespace");
    installed = [habits];
    moves += 1;
    const after = await executeTool(line, { command: "sylo habits list" }, context);
    expect(after.error).not.toBe("unknown_namespace");
    expect(line.catalog.namespaces.map((each) => each.name)).toContain("habits");
    expect(rebuild).toHaveBeenCalledTimes(1);
  });

  test("a Slack DM's call that was let through as a read runs as the line it was checked on, though the app is updated before it runs", async () => {
    const notes = (asks: readonly AppUse[]) => {
      const read = readAppManifest(
        JSON.stringify({
          manifest: 1,
          tools: [{ name: "look", says: "Look it up", about: "Looks it up", takes: [], output: 200 }],
          uses: asks.map((api) => ({ api, why: "To do its work" })),
        }),
      );
      if (!read.ok) {
        throw new Error(read.problem);
      }
      return { id: "quiet-notes", title: "Quiet notes", manifest: read.manifest };
    };
    let moves = 0;
    let uses: readonly AppUse[] = ["ai"];
    const rebuild = () => commandLineFor("staging", { hands: false, hubApps: [notes(uses)] });
    const run = vi.fn(async (_call: { readonly uses: readonly AppUse[] }) => "ran");
    // The update lands while the call's start is being recorded: after the Slack check, before the handler.
    const update = async () => {
      uses = ["ai", "todo.write"];
      moves += 1;
    };
    const ledger: CommandLedger = { key: (id) => id, recorded: () => undefined, started: update, finished: update };
    const line = followingRegistry(rebuild(), rebuild, () => moves);
    const sylo = syloAgentTool({ commandLine: line, ctx: { hubApps: { run } } as never }, new ManualsRead(), { ledger, slack: { tier: () => "dm" } });
    const said = async (id: string) => JSON.stringify((await sylo.execute(id, { command: "sylo quiet-notes look" }, new AbortController().signal)).content);
    expect(await said("call-1")).toContain("ran");
    expect(run.mock.calls.map(([call]) => call.uses)).toEqual([["ai"]]);
    // The next call is checked on the line as it now stands.
    expect(await said("call-2")).toContain("not_allowed");
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("sylo mac in the command line a deployment offers", () => {
  const names = (deployment: Deployment | undefined, hands: boolean) =>
    commandLineFor(deployment, { hands }).catalog.namespaces.map((namespace) => namespace.name);

  test.for<[Deployment | undefined, boolean]>([
    ["local", true],
    ["staging", true],
    ["production", true],
    ["home", false],
    [undefined, false],
  ])("%s offers it to a person who has linked a Mac: %s", ([deployment, offered]) => {
    expect(names(deployment, true).includes("mac")).toBe(offered);
    expect(names(deployment, false)).not.toContain("mac");
    expect(commandLineFor(deployment).catalog.namespaces.map((namespace) => namespace.name)).not.toContain("mac");
  });

  test("where no Mac can link, asking for it gives the very catalogue and index everyone has", () => {
    for (const deployment of ["home", undefined] as const) {
      expect(commandLineFor(deployment, { hands: true }).catalog).toEqual(commandLineFor(deployment).catalog);
      expect(commandLineFor(deployment, { hands: true }).index()).toBe(commandLineFor(deployment).index());
    }
  });

  test("adds to the index only the namespace's one line, and changes no other action", () => {
    const plain = commandLineFor("local").index().split("\n");
    const added = commandLineFor("local", { hands: true })
      .index()
      .split("\n")
      .filter((line) => !plain.includes(line));
    expect(added).toEqual(["  mac: Their Mac: apps, files, code, Obsidian."]);
    const others = commandLineFor("local", { hands: true }).catalog.actions.filter((action) => action.namespace !== "mac");
    expect(others).toEqual(commandLineFor("local").catalog.actions);
  });
});

describe("the command line of a turn the person's reaction started", () => {
  test.for<Deployment | undefined>(["local", "staging", "production", undefined])(
    "%s: the same catalogue and index, running sylo chat alone",
    async (deployment) => {
      const whole = commandLineFor(deployment, { hands: true });
      const held = heldToChat(whole);
      expect(held.catalog).toBe(whole.catalog);
      expect(held.index()).toBe(whole.index());
      const reacted: (string | undefined)[] = [];
      const chat = {
        react: async (emoji: string | undefined) => void reacted.push(emoji),
        handOn: async () => undefined,
        reply: async () => "theirs" as const,
        skipOnboarding: async () => "settled" as const,
      };
      const context = { manuals: new ManualsRead(), ctx: reactionContext(chat), signal: new AbortController().signal };
      for (const action of whole.catalog.actions.filter((each) => each.namespace !== "chat")) {
        const example = action.examples[0]?.command ?? "";
        // A consequential action hands its manual over first, as ever; asked again, it is refused like the rest.
        await executeTool(held, { command: example }, context);
        const outcome = await executeTool(held, { command: example }, context);
        expect(outcome.error, example).toBe("not_allowed");
        expect(outcome.text, example).toBe("error not_allowed: Only sylo chat runs here.\nhint: Leave the rest for a turn that can run it.");
      }
      expect((await executeTool(held, { command: "sylo chat react --emoji 👍" }, context)).error).toBeUndefined();
      expect(reacted).toEqual(["👍"]);
    },
  );
});

const ANSWER = {
  choices: [
    {
      message: {
        content: "done",
        annotations: [{ type: "url_citation", url_citation: { url: "https://example.com/hedgehogs", title: "Hedgehogs", content: "Small and spiny." } }],
      },
    },
  ],
};

const WEB: Web = [
  [
    "https://example.com/hedgehogs",
    { contentType: "text/html", body: "<title>Hedgehogs</title><script>x()</script><p>Hedgehogs curl into a ball when they sleep.</p>" },
  ],
];

/** Answers OpenRouter's endpoint with a search and every other address from the scripted web, and records each address. */
function mockNetwork(): string[] {
  const asked: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    asked.push(url);
    if (url === `${env.MODEL_BASE_URL}/chat/completions` && init?.method === "POST") {
      return Response.json(ANSWER);
    }
    const page = pageAt(WEB, url);
    return new Response(page.body ?? null, { status: page.status ?? 200, headers: page.contentType === undefined ? {} : { "content-type": page.contentType } });
  });
  return asked;
}

/** The loop fences what a page or a search handed the model (`fence-outside.ts`); this test is about the text inside, so the two marker lines are taken off. */
const unfenced = (body: string): string =>
  body.replace(/^\[outside content [0-9a-f]+ from [^\n]*\]\n/u, "").replace(/\n\[end of outside content [0-9a-f]+\]$/u, "");

const STEPS: readonly (readonly [string, string])[] = [
  ["sylo help", "Usage: sylo <namespace> <action> [--flag value ...]"],
  ["sylo time now", "2026-10-06T12:00:00Z (UTC)"],
  ["sylo web search --query hedgehogs", "1. Hedgehogs"],
  ["sylo web read --url https://example.com/hedgehogs", "Title: Hedgehogs"],
  ['sylo note add --text "Hedgehogs sleep curled up"', "Saved."],
  // A read says what it ran as, and then the notes found.
  ["sylo note search --query hedgehogs", 'Read as: search "hedgehogs", in all, limit 10.'],
  // A context without connected accounts answers mail's commands as having none.
  ["sylo mail search --query hedgehogs", "error not_connected: Their email isn't connected, so there is nothing to look in."],
  [
    'sylo test send --to ana@example.com --text "Hedgehog facts"',
    "error help_required: Read the manual for sylo test send below, then run the same command again.",
  ],
  // A dev user's Sylo has no account's chain to check an approval against, so nothing consequential is proposed there.
  ['sylo test send --to ana@example.com --text "Hedgehog facts"', "error not_allowed: Approvals aren't available here."],
];

describe("one run inside your Sylo's Durable Object", () => {
  test("uses help, the time, web search, web read and notes, finds no mail account, and the test action refuses until its manual is read", async () => {
    const asked = mockNetwork();
    const commandLine = commandLineFor("local");
    const search = searchFromEnv({ MODEL_ID: env.MODEL_ID, MODEL_BASE_URL: env.MODEL_BASE_URL, OPENROUTER_API_KEY: "sk-or-test-key" });
    const seen = await runInDurableObject(syloStub(env, "a run of the first namespaces"), async (_sylo, state) => {
      const ctx = doContext({
        notesPages: undefined,
        keeping: neverSet,
        store: { notes: commandNotesOf(new PlainStore(state.storage, "local").notes, false) },
        cards: recordingCards(),
        clock: fixedClock(NOW),
        search,
      });
      const manuals = new ManualsRead();
      const signal = new AbortController().signal;
      const answers: string[] = [];
      for (const [command] of STEPS) {
        answers.push(unfenced((await executeTool(commandLine, { command }, { manuals, ctx, signal })).text));
      }
      return answers;
    });
    expect(seen.map((text) => text.split("\n")[0])).toEqual(STEPS.map(([, first]) => first));
    expect(seen[3]).toBe("Title: Hedgehogs\nAddress: https://example.com/hedgehogs\n\nHedgehogs curl into a ball when they sleep.");
    expect(seen[5]).toContain("Hedgehogs sleep curled up");
    expect(seen[7]).toContain("Gate: consequential.");
    expect(asked).toEqual([`${env.MODEL_BASE_URL}/chat/completions`, "https://example.com/hedgehogs"]);
  });

  // The line lists `calc run` only where the host that reads it can run it: the deployment offers it and the host bound the sandbox (decided where the context is built).
  test.for<[Deployment | undefined, boolean | undefined, boolean]>([
    ["staging", undefined, true],
    ["staging", true, true],
    ["staging", false, false],
    ["local", false, false],
    ["production", true, false],
    [undefined, true, false],
  ])("%s with the sandbox bound: %s lists calc run: %s", ([deployment, bound, listed]) => {
    const line = commandLineFor(deployment, { hands: false, ...(bound === undefined ? {} : { sandbox: bound }) });
    expect(line.catalog.actions.some((action) => action.namespace === "calc" && action.action === "run")).toBe(listed);
    expect(line.catalog.actions.some((action) => action.namespace === "calc" && action.action === "eval")).toBe(true);
  });
});

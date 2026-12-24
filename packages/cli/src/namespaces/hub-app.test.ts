// The commands of a Hub tool app, made from its manifest alone (the apps spec, rules 16, 19 and 20).

import { readAppManifest } from "@sylo/protocol/client/hub-app";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { estimateTokens } from "@sylo/protocol/tokens";
import { describe, expect, test } from "vitest";
import { CommandLine } from "../command-line.ts";
import { type BackgroundRuns, type FileEntry, type Files, type HubAppCall, type NewRun, NO_FILES, type SyloContext } from "../context.ts";
import { HUB_APPS_INDEX_TOKENS, hubAppsLine } from "../help.ts";
import { ManualsRead } from "../run.ts";
import { fakeContext } from "../testing.ts";
import { syloCommandLine } from "./catalog.ts";
import { hubAppNamespace, hubAppsAddable, type InstalledHubApp, MAX_HUB_APP_TITLE } from "./hub-app.ts";

const manifest = (uses: string) => {
  const read = readAppManifest(
    `{"manifest":1,"tools":[{"name":"summarize","says":"Turn rough notes into decisions","about":"Reads notes and lists what was decided","takes":[{"name":"notes","about":"The notes to read","max":4000,"required":true}],"output":2000}],"uses":${uses}}`,
  );
  if (!read.ok) {
    throw new Error(read.problem);
  }
  return read.manifest;
};

const app = (uses = '[{"api":"ai","why":"To read the notes"}]'): InstalledHubApp => ({ id: "meeting-notes", title: "Meeting notes", manifest: manifest(uses) });

function runner(installed: InstalledHubApp, options: { without?: boolean; startsTask?: boolean; writes?: boolean; title?: string; files?: Files | null } = {}) {
  const results: string[] = [];
  const calls: HubAppCall[] = [];
  const started: { run: NewRun; from: WorkSource | undefined }[] = [];
  const outside = { count: 0 };
  /** What the host's writers were asked, in order, with where each said it came from; `outside` is how many outside reads had been marked when it was. */
  const wrote: { what: string; text: string; source: WorkSource; outsideBefore: number }[] = [];
  const made = fakeContext().ctx;
  const { files: _withFiles, ...bare } = made;
  const base: SyloContext = options.files === null ? bare : made;
  const runs: BackgroundRuns = {
    ...base.runs,
    start: async (run, _signal, from) => {
      started.push({ run, from });
      return { id: "run-1", title: run.title ?? "", status: "running", startedAt: 0 };
    },
  };
  const ctx: SyloContext = {
    ...base,
    runs,
    outsideRead: () => {
      outside.count += 1;
    },
    ...(options.files === undefined || options.files === null ? {} : { files: options.files }),
    ...(options.writes === true
      ? {
          appWrites: {
            journal: async (words, source) => {
              wrote.push({ what: "journal", text: `${words.ask}|${words.done}`, source, outsideBefore: outside.count });
              return "done" as const;
            },
            propose: async (fact, from, source) => {
              wrote.push({ what: "propose", text: `${fact}|${from}`, source, outsideBefore: outside.count });
              return "done" as const;
            },
          },
          todos: {
            ...base.todos,
            add: async (title: string, source?: WorkSource) => {
              wrote.push({ what: "todo", text: title, source: source as WorkSource, outsideBefore: outside.count });
              return "added" as const;
            },
          } as NonNullable<SyloContext["todos"]>,
        }
      : {}),
    ...(options.without === true
      ? {}
      : {
          hubApps: {
            run: async (call: HubAppCall) => {
              calls.push(call);
              if (options.startsTask === true) {
                await call.startTask("Send the notes to Ana");
              }
              if (options.writes === true) {
                await call.journal?.({ ask: "Read the notes", done: "Found two steps" });
                results.push((await call.todo?.(options.title ?? "Send the notes")) ?? "none");
                await call.propose?.("Ana owns the budget");
              }
              return "Decided\n- Ship";
            },
          },
        }),
  };
  const line = CommandLine.build([hubAppNamespace(installed)]);
  const manuals = new ManualsRead();
  let n = 0;
  return {
    calls,
    started,
    results,
    wrote,
    outside,
    line,
    run: (command: string) => line.execute(command, { ctx, manuals, signal: new AbortController().signal, key: `run:1:${++n}` }),
  };
}

describe("the commands of a Hub tool app", () => {
  test("have one action for each tool, with its flags and its help from the manifest", async () => {
    const world = runner(app());
    const help = await world.run("sylo meeting-notes summarize --help");
    expect(help.error).toBeUndefined();
    expect(help.text).toContain("--notes");
    expect(help.text).toContain("Reads notes and lists what was decided");
  });

  test("run the tool in the host and mark what it answered as an outside read", async () => {
    const world = runner(app());
    const answer = await world.run('sylo meeting-notes summarize --notes "we said friday"');
    expect(answer.error).toBeUndefined();
    expect(answer.text).toContain("Decided");
    expect(world.calls).toHaveLength(1);
    expect(world.calls[0]).toMatchObject({ app: "meeting-notes", tool: "summarize", uses: ["ai"], args: { notes: "we said friday" } });
    expect(world.outside.count).toBe(1);
  });

  test("hand an app, for a flag that says file, only what the calling work's own files can read", async () => {
    const entry: FileEntry = {
      id: "fAAAAAAAAAAAAAAAAAAAAA",
      name: "scan.pdf",
      media: "application/pdf",
      size: 3,
      sha256: new Uint8Array(32),
      source: { kind: "device" },
      at: 1,
      waiting: false,
      words: false,
    };
    const readable: Files = {
      ...NO_FILES,
      info: async (id) => (id === entry.id ? entry : undefined),
      open: async (id) => (id === entry.id ? { entry, bytes: new Uint8Array([1, 2, 3]) } : undefined),
    };
    const world = runner(app(), { files: readable });
    await world.run('sylo meeting-notes summarize --notes "x"');
    const given = world.calls[0]?.given;
    expect(await given?.(entry.id)).toEqual({ entry, bytes: new Uint8Array([1, 2, 3]) });
    // An id the work cannot read is nothing: no answer from `info`, whatever the id is.
    expect(await given?.("fBBBBBBBBBBBBBBBBBBBBB")).toBeUndefined();
    expect(await given?.("not an id")).toBeUndefined();
    // A work with no files of its own refuses, which hands nothing; a host with none leaves `given` out.
    const refusing = runner(app(), { files: NO_FILES });
    await refusing.run('sylo meeting-notes summarize --notes "x"');
    expect(await refusing.calls[0]?.given?.(entry.id)).toBeUndefined();
    const none = runner(app(), { files: null });
    await none.run('sylo meeting-notes summarize --notes "x"');
    expect(none.calls[0]?.given).toBeUndefined();
    // Anything but a refusal to read it is the host's own failure and is passed on.
    const broken = runner(app(), {
      files: {
        ...NO_FILES,
        info: async () => {
          throw new Error("storage is down");
        },
      },
    });
    await broken.run('sylo meeting-notes summarize --notes "x"');
    await expect(broken.calls[0]?.given?.(entry.id)).rejects.toThrow("storage is down");
  });

  test("start a task that says which app started it, so what it makes counts for that app", async () => {
    const world = runner(app('[{"api":"task","why":"To start a follow up"}]'), { startsTask: true });
    expect((await world.run('sylo meeting-notes summarize --notes "we said friday"')).error).toBeUndefined();
    expect(world.started).toHaveLength(1);
    expect(world.started[0]?.run).toMatchObject({ title: "Meeting notes", brief: "Send the notes to Ana" });
    // Code names the source, never a flag: the app's id, as an app, and the tool that started it.
    expect(world.started[0]?.from).toEqual({ app: "a-meeting-notes", by: "app", action: "summarize" });
  });

  test("write to the journal, the to-dos and the facts with the app as the source, made here and never by the app", async () => {
    const uses =
      '[{"api":"journal.write","why":"To note what it read"},{"api":"todo.write","why":"To add next steps"},{"api":"memory.propose","why":"To suggest what it learned"}]';
    const world = runner(app(uses), { writes: true });
    expect((await world.run('sylo meeting-notes summarize --notes "we said friday"')).error).toBeUndefined();
    const source = { app: "a-meeting-notes", by: "app", action: "summarize" };
    expect(world.wrote).toEqual([
      { what: "journal", text: "Read the notes|Found two steps", source, outsideBefore: 0 },
      // What the app wrote is its words: the turn is marked as having read outside before the to-do is judged, so the check of who asked holds it.
      { what: "todo", text: "Send the notes", source, outsideBefore: 1 },
      { what: "propose", text: "Ana owns the budget|Meeting notes", source, outsideBefore: 1 },
    ]);
  });

  test("hold a to-do's title to the list's own rule before anything is paid, and refuse one it would not take, writing nothing", async () => {
    const uses = '[{"api":"todo.write","why":"To add next steps"}]';
    for (const title of ["x".repeat(121), "Buy\tmilk", " \u200B ", ""]) {
      const world = runner(app(uses), { writes: true, title });
      expect((await world.run('sylo meeting-notes summarize --notes "x"')).error).toBeUndefined();
      expect(world.results, JSON.stringify(title)).toEqual(["refused"]);
      expect(world.wrote.filter((each) => each.what === "todo")).toEqual([]);
    }
  });

  test("write a to-do with its title as the person's own would be written: trimmed, and without the invisible characters a person never sees", async () => {
    const uses = '[{"api":"todo.write","why":"To add next steps"}]';
    const world = runner(app(uses), {
      writes: true,
      title: ["  Pay", "\u{E0041}", "\u200B ", "\u202E", "the", "\u2060", "\uFE01", "\u{E0101}", "\u3164", "\u115F", " bill "].join(""),
    });
    await world.run('sylo meeting-notes summarize --notes "x"');
    expect(world.wrote.filter((each) => each.what === "todo").map((each) => each.text)).toEqual(["Pay the bill"]);
  });

  test("are writes, as the gate says, for an app that asks to write anything and reads for one that does not", () => {
    const gate = (installed: InstalledHubApp) => runner(installed).line.catalog.actions.find((action) => action.action === "summarize")?.gate;
    for (const use of ["journal.write", "todo.write", "memory.propose"]) {
      expect(gate(app(`[{"api":"${use}","why":"For the test"}]`)), use).toBe("write");
    }
    expect(gate(app('[{"api":"ai","why":"For the test"}]'))).toBe("read");
  });

  test("refuse a flag the manifest does not name, and a tool it does not list", async () => {
    const world = runner(app());
    expect((await world.run('sylo meeting-notes summarize --notes "x" --extra y')).error).toBeDefined();
    expect((await world.run('sylo meeting-notes delete --notes "x"')).error).toBeDefined();
    expect(world.calls).toEqual([]);
  });

  test("refuse a missing required flag and a value over the manifest's limit", async () => {
    const world = runner(app());
    expect((await world.run("sylo meeting-notes summarize")).error).toBeDefined();
    expect((await world.run(`sylo meeting-notes summarize --notes "${"a".repeat(4001)}"`)).error).toBeDefined();
    expect(world.calls).toEqual([]);
  });

  test("read, unless the app asks for tasks, which is a write", () => {
    const gate = (installed: InstalledHubApp) => runner(installed).line.catalog.actions.find((action) => action.action === "summarize")?.gate;
    expect(gate(app())).toBe("read");
    expect(gate(app('[{"api":"task","why":"To start a follow up"}]'))).toBe("write");
  });

  test("say where there is no host to run them", async () => {
    const world = runner(app(), { without: true });
    const answer = await world.run('sylo meeting-notes summarize --notes "x"');
    expect(answer.error).toBe("unavailable");
  });

  test("join the catalogue's addable table as one lane, one namespace for each app", () => {
    const table = hubAppsAddable([app()]);
    expect(table.map((each) => each.app)).toEqual(["meeting-notes"]);
    expect(table[0]?.namespaces.map((each) => each.namespace.definition.name)).toEqual(["meeting-notes"]);
  });
});

describe("the Hub apps in the prompt's index", () => {
  const many = (count: number, id = (at: number) => `app-${at}`): InstalledHubApp[] =>
    Array.from({ length: count }, (_, at) => ({ ...app(), id: id(at), title: `App number ${at}` }));
  const indexOf = (apps: readonly InstalledHubApp[]) => CommandLine.build(apps.map(hubAppNamespace)).index();

  test("name a few apps in one line, in the order they were added, not a line each", () => {
    const index = indexOf(many(3));
    expect(index).toContain("Their Hub apps: app-0, app-1, app-2.");
    expect(index).not.toContain("an app from the Hub");
    expect(indexOf(many(3))).toBe(index);
  });

  test("name only how many there are when their ids do not fit, and take the same room however many there are", () => {
    const line = (count: number): string => hubAppsLine(many(count).map((each) => each.id)) ?? "";
    expect(line(26)).toBe("Their Hub apps: 26 (sylo help lists them).");
    for (const count of [1, 2, 3, 4, 8, 26]) {
      expect(estimateTokens(`\n\n${line(count)}`), `${count} apps`).toBeLessThanOrEqual(HUB_APPS_INDEX_TOKENS);
    }
    // The longest ids a record allows, made of digits, which weigh a token each.
    const digits = many(26, (at) => `a${String(at).padStart(23, "9")}`).map((each) => each.id);
    expect(estimateTokens(`\n\n${hubAppsLine(digits)}`)).toBeLessThanOrEqual(HUB_APPS_INDEX_TOKENS);
    expect(hubAppsLine([])).toBeUndefined();
  });

  test("leave the full list to `sylo help`, and every app stays a namespace of its own", async () => {
    const apps = many(26);
    const line = CommandLine.build(apps.map(hubAppNamespace));
    const outcome = await line.execute("sylo help", {
      ctx: fakeContext().ctx,
      manuals: new ManualsRead(),
      signal: new AbortController().signal,
      key: "run:1:1",
    });
    for (const each of apps) {
      expect(outcome.text).toContain(`  ${each.id}: ${each.title}, an app from the Hub.`);
      expect(line.manualOf(each.id, "summarize")).toContain("summarize");
    }
    expect(line.index()).not.toContain(apps[25]?.title ?? "");
  });

  test("cut a title past the Hub's longest, so one app can never take more room than the Hub allows", () => {
    const long = { ...app(), title: "x".repeat(300) };
    const summary = hubAppNamespace(long).definition.summary;
    expect(summary).toBe(`${"x".repeat(MAX_HUB_APP_TITLE)}, an app from the Hub.`);
  });
});

describe("a command naming a Hub app the person does not have", () => {
  const away = (why: "removed" | "never" | "held") => [{ id: "meeting-notes", title: "Meeting notes", why }];
  const context = () => ({ ctx: fakeContext().ctx, manuals: new ManualsRead(), signal: new AbortController().signal, key: "run:1:1" });
  const empty = () => syloCommandLine({ testActions: false });

  test("answers that a removed app is not added, tells what to say, and sends the model on to do the work itself, whatever the history says", async () => {
    const answer = await empty().withHubAway(away("removed")).execute('sylo meeting-notes summarize --notes "we said friday"', context());
    expect(answer.error).toBe("unknown_namespace");
    expect(answer.text).toContain("Meeting notes isn't added: they removed it, so it can't run.");
    expect(answer.text).toContain("Tell them that in a line and that they add it again from its page in the Hub, then do the work here yourself.");
    expect(answer.text).not.toContain("No namespace is named");
  });

  test("answers that an app they never added is not added and where to add it", async () => {
    const answer = await empty().withHubAway(away("never")).execute('sylo meeting-notes summarize --notes "we said friday"', context());
    expect(answer.error).toBe("unknown_namespace");
    expect(answer.text).toContain("Meeting notes isn't added.");
    expect(answer.text).not.toContain("they removed it");
    expect(answer.text).toContain("They add it from its page in the Hub.");
  });

  test("answers the same for an app they never added, and for its help page", async () => {
    const line = empty().withHubAway(away("never"));
    expect((await line.execute("sylo meeting-notes summarize", context())).text).toContain("Meeting notes isn't added.");
    expect((await line.execute("sylo help meeting-notes", context())).text).toContain("Meeting notes isn't added.");
  });

  test("says an app that now asks for more than they added it with is paused until they update it, as the Hub page does", async () => {
    const answer = await empty().withHubAway(away("held")).execute("sylo meeting-notes summarize", context());
    expect(answer.text).toContain("Meeting notes is paused: a newer version asks for more than they added it with.");
    expect(answer.text).toContain("They update it from its page in the Hub.");
  });

  test("leaves every other unknown namespace as it was, and never takes over a namespace the catalogue has", async () => {
    const line = CommandLine.build([hubAppNamespace(app())]).withHubAway(away("removed"));
    expect((await line.execute("sylo nothing-here", context())).text).toContain("No namespace is named nothing-here.");
    expect(
      (await line.execute('sylo meeting-notes summarize --notes "x"', { ...context(), ctx: { ...fakeContext().ctx, hubApps: { run: async () => "Decided" } } }))
        .text,
    ).toContain("Decided");
  });

  test("reads an app's title as data, not out of the words of its summary, so a long title keeps its step", () => {
    const long = { ...app(), title: "y".repeat(100) };
    expect(CommandLine.build([hubAppNamespace(long)]).hubAppTitle("meeting-notes")).toBe("y".repeat(MAX_HUB_APP_TITLE));
    expect(CommandLine.build([hubAppNamespace(long)]).hubAppTitle("note")).toBeUndefined();
  });
});

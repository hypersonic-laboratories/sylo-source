// The Hub tool apps a person added, from a record and a signed Hub (the apps spec, rules 15 to 22): the seeds are the ones the Hub's build makes and a test key
// signs (apps/hub/src/app-seed.test.ts), read by the real core and run in a real Dynamic Worker.

import { env } from "cloudflare:test";
import { CommandError } from "@sylo/cli/command";
import type { AppWriteResult, HubAppCall } from "@sylo/cli/context";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { type AppUse, appUses } from "@sylo/protocol/client/hub-app";
import { describe, expect, it, vi } from "vitest";
import { type HubSeed, type HubSkills, readHubSkills } from "../skills/hub.ts";
import { labelModel } from "../turn-host.ts";
import { type AppAiCall, type AppAiRequest, type AppAiResult, askApp } from "./ai.ts";
import { TASKS_A_DAY, TODOS_A_DAY } from "./caps.ts";
import type { CountStorage } from "./day-counts.ts";
import { HubAppsDesk, type HubAppsHost, lineOf } from "./desk.ts";
import { type AppApi, AppFailed, type AppSandbox, SyloError, workerLoaderSandbox } from "./sandbox.ts";
import seeds from "./seeds.fixture.json" with { type: "json" };

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const NOW = (seeds.published as HubSeed).issued + 86_400_000;
const signal = new AbortController().signal;

async function indexOf(name: keyof typeof seeds): Promise<HubSkills> {
  const read = await readHubSkills(core, seeds[name] as unknown as HubSeed, NOW, "staging");
  if ("ok" in read) {
    throw new Error(read.code);
  }
  return read;
}

const NO_CALLS = { aiCalls: 0, tasks: 0, journal: 0, todos: 0, facts: 0 } as const;
const ANSWER = '{"decisions":["Ship on Friday"],"steps":[{"what":"Send the notes","who":"Ana","when":"Thursday"}],"questions":[]}';

interface World {
  readonly desk: HubAppsDesk;
  readonly record: { apps: string[] };
  readonly removed: string[][];
  /** The ids the record says the person took out, and when (ms). */
  removedByPerson: Record<string, number>;
  readonly asked: { instruction: string; input: string }[];
  readonly logs: { event: string; fields: Record<string, unknown> }[];
  grants: Record<string, AppUse[]>;
  pins: Record<string, { manifest: string; bundle: string }>;
  /** What the person was shown when they added each app. Unless a test sets it, it is the manifest the index holds the first time it is read (the record keeps it from then on); a test sets it to undefined to add again from a page that shows the index as it is now. */
  shown: Record<string, string> | undefined;
  index: HubSkills | undefined;
  readonly taken: Set<string>;
  /** The time the host says it is: `NOW` unless a test moves it. */
  at: number;
  /** How many times the desk said its standing or the cost of an app moved, and what it says the AI calls of an app cost. */
  moves: number;
  sparks: { today: number; week: number };
  /** What the AI answers; undefined for none to give (the account's day is spent). */
  answer: string | undefined;
  /** When set, the AI call fails with it: the model's own trouble. */
  failure: Error | undefined;
  /** Every request the host was asked to make, as the model would get it. */
  readonly requests: AppAiRequest[];
  /** When set, what the host answers to a request, in place of `answer`. */
  reply: ((request: AppAiRequest) => AppAiResult | Promise<AppAiResult>) | undefined;
}

function world(
  index: HubSkills | undefined,
  options: { apps?: string[]; sandbox?: AppSandbox | undefined; dailyAiCalls?: number; counts?: CountStorage } = {},
): World {
  const w: World = {
    record: { apps: options.apps ?? ["meeting-notes"] },
    removed: [],
    removedByPerson: {},
    asked: [],
    logs: [],
    grants: {},
    pins: {},
    shown: undefined,
    index,
    taken: new Set(),
    at: NOW,
    moves: 0,
    sparks: { today: 0, week: 0 },
    answer: ANSWER,
    failure: undefined,
    requests: [],
    reply: undefined,
    desk: undefined as unknown as HubAppsDesk,
  };
  const host: HubAppsHost = {
    index: async () => w.index,
    ready: () => true,
    listed: () => w.record.apps,
    removed: () => w.removedByPerson,
    taken: (namespace) => w.taken.has(namespace),
    remove: async (ids) => {
      w.removed.push([...ids]);
      w.record.apps = w.record.apps.filter((app) => !ids.includes(app));
    },
    sandbox: () => ("sandbox" in options ? options.sandbox : workerLoaderSandbox((env as unknown as { LOADER: WorkerLoader }).LOADER, "person-a")),
    ask: async (_app, request) => {
      w.asked.push({ instruction: request.system, input: request.messages[0]?.content ?? "" });
      w.requests.push(request);
      if (w.failure !== undefined) {
        throw w.failure;
      }
      if (w.reply !== undefined) {
        return w.reply(request);
      }
      return w.answer === undefined ? { ok: false, code: "out_of_sparks", counts: false, sent: false } : { ok: true, text: w.answer };
    },
    spent: () => w.sparks,
    moved: () => {
      w.moves += 1;
    },
    grants: () => w.grants,
    shown: () => {
      w.shown ??= Object.fromEntries(
        (w.index?.others ?? []).flatMap((each) => (each.isolate === undefined ? [] : ([[each.id, each.isolate.manifest.hash]] as [string, string][]))),
      );
      return w.shown;
    },
    pins: () => w.pins,
    keepGrants: async (grants, pins, spent) => {
      // As the record does it, in the same write: what the person was shown for an app in `spent` is used up.
      w.shown = Object.fromEntries(Object.entries(w.shown ?? {}).filter(([app]) => !spent.includes(app)));
      w.grants = Object.fromEntries(Object.entries(grants).map(([app, uses]) => [app, [...uses]]));
      w.pins = Object.fromEntries(Object.entries(pins).map(([app, pin]) => [app, { ...pin }]));
      return true;
    },
    now: () => w.at,
    log: (event, fields) => w.logs.push({ event, fields }),
    ...(options.dailyAiCalls === undefined ? {} : { dailyAiCalls: options.dailyAiCalls }),
    ...(options.counts === undefined ? {} : { counts: options.counts }),
  };
  (w as { desk: HubAppsDesk }).desk = new HubAppsDesk(host);
  return w;
}

/** What the capability hands the desk for `sylo.ai(instruction, input)`. */
const aiCall = (instruction: string, input: string): AppAiCall => ({ instruction, turns: [{ role: "user", content: input }] });

const call = (tool = "summarize", args: Record<string, string> = { notes: "we said friday" }) => ({
  app: "meeting-notes",
  tool,
  uses: appUses as readonly AppUse[],
  args,
  startTask: async () => "Started a task.",
  signal,
});

describe("the app as the Hub publishes it", () => {
  it("is read with its code and manifest checked by hash, and its page agreeing with the manifest", async () => {
    const index = await indexOf("published");
    expect(index.skipped).toEqual([]);
    const entry = index.others.find((each) => each.id === "meeting-notes");
    expect(entry?.isolate?.manifest.read.tools.map((tool) => tool.name)).toEqual(["summarize"]);
    expect(entry?.isolate?.bundle.text).toContain("class MeetingNotes");
    expect(entry?.abilities).toEqual(["Turn rough meeting notes into decisions, next steps and open questions"]);
  });

  it("is left out when its code is not the file its hash names", async () => {
    const seed = structuredClone(seeds.published) as unknown as HubSeed & { blobs: Record<string, string> };
    const entry = (JSON.parse(seed.index.text) as { entries: { bundle: string }[] }).entries[0] as { bundle: string };
    seed.blobs[entry.bundle] = btoa("export default {}");
    const read = await readHubSkills(core, seed, NOW, "staging");
    if ("ok" in read) {
      throw new Error(read.code);
    }
    expect(read.others).toEqual([]);
    expect(read.skipped).toEqual([{ id: "meeting-notes", code: "hash_mismatch" }]);
  });
});

describe("an app the person added", () => {
  it("stands once the record lists it, and runs in its own sandbox with only what it asked for", async () => {
    const w = world(await indexOf("published"));
    expect(w.desk.installed()).toEqual([]);
    expect(await w.desk.refresh()).toBe(true);
    expect(w.desk.installed().map((app) => app.id)).toEqual(["meeting-notes"]);
    expect(w.grants).toEqual({ "meeting-notes": ["ai"] });
    const answer = await w.desk.run(call());
    expect(answer).toBe("Decided\n- Ship on Friday\n\nNext steps\n- Send the notes (Ana, Thursday)");
    expect(w.asked).toHaveLength(1);
    expect(w.asked[0]?.input).toBe("<notes>\nwe said friday\n</notes>");
    // The log holds the app, the tool and counts, never the notes or the answer.
    const ran = w.logs.find((each) => each.event === "hubapp.run");
    expect(ran?.fields).toMatchObject({ app: "meeting-notes", tool: "summarize", ok: true, ai: 1, tasks: 0 });
    expect(JSON.stringify(w.logs)).not.toContain("friday");
  });

  it("does not stand while the record does not list it, and its grant goes with it", async () => {
    const w = world(await indexOf("published"));
    await w.desk.refresh();
    w.record.apps = [];
    await w.desk.refresh();
    expect(w.desk.installed()).toEqual([]);
    expect(w.grants).toEqual({});
    await expect(w.desk.run(call())).rejects.toMatchObject({ error: { code: "not_found" } });
  });

  it("is held when a new version asks for more than it was added with, until it is added again", async () => {
    const w = world(await indexOf("published"));
    await w.desk.refresh();
    w.index = await indexOf("widened");
    expect(await w.desk.refresh()).toBe(true);
    expect(w.desk.installed()).toEqual([]);
    expect(w.desk.held()).toEqual(["meeting-notes"]);
    expect(w.grants).toEqual({ "meeting-notes": ["ai"] });
    // Its standing, for the devices: held, with the manifest a page must show for an update to consent to it.
    expect(w.desk.status()).toEqual({
      "meeting-notes": { state: "held", manifest: (await indexOf("widened")).others[0]?.isolate?.manifest.hash, sparks: { today: 0, week: 0 } },
    });
    // Updated from a page that shows the new manifest, with no removing and adding again: granted what it now asks, pinned, and it runs.
    w.shown = undefined;
    expect(await w.desk.refresh()).toBe(true);
    expect(w.desk.held()).toEqual([]);
    expect(w.desk.installed().map((app) => app.manifest.uses.map((use) => use.api))).toEqual([["task", "ai"]]);
    expect(w.grants).toEqual({ "meeting-notes": ["task", "ai"] });
    expect(w.desk.status()["meeting-notes"]?.state).toBe("running");
  });

  it("pins the version it was added with, and takes a newer one on its own only when it asks for nothing more", async () => {
    const w = world(await indexOf("published"));
    await w.desk.refresh();
    const first = (await indexOf("published")).others[0]?.isolate;
    expect(w.pins).toEqual({ "meeting-notes": { manifest: first?.manifest.hash, bundle: first?.bundle.hash } });
    // A new bundle under the same manifest is a new version that asks for nothing more: pinned again, running, logged by count.
    w.index = await indexOf("fixed");
    expect(await w.desk.refresh()).toBe(true);
    const fixed = w.index.others[0]?.isolate;
    expect(w.pins).toEqual({ "meeting-notes": { manifest: fixed?.manifest.hash, bundle: fixed?.bundle.hash } });
    expect(Object.values(w.pins)[0]?.bundle).not.toBe(first?.bundle.hash);
    expect(w.logs.filter((each) => each.event === "hubapp.updated").map((each) => each.fields)).toEqual([{ count: 1 }]);
    expect(w.desk.held()).toEqual([]);
    // A version that asks for more is not pinned: the pin stays on the one that runs for the person, and the app waits.
    w.index = await indexOf("widened");
    await w.desk.refresh();
    expect(w.desk.held()).toEqual(["meeting-notes"]);
    expect(Object.values(w.pins)[0]?.bundle).toBe(fixed?.bundle.hash);
  });

  it("takes a newer version that asks for less on its own, and the grant narrows to what that version asks", async () => {
    const w = world(await indexOf("widened"));
    await w.desk.refresh();
    expect(w.grants).toEqual({ "meeting-notes": ["task", "ai"] });
    w.index = await indexOf("published");
    await w.desk.refresh();
    expect(w.desk.held()).toEqual([]);
    expect(w.desk.installed().map((app) => app.id)).toEqual(["meeting-notes"]);
    expect(Object.values(w.pins)[0]?.manifest).toBe((await indexOf("published")).others[0]?.isolate?.manifest.hash);
    expect(w.grants).toEqual({ "meeting-notes": ["ai"] });
  });

  it("holds a version that asks for what an older, wider one was granted, once a narrower one was taken in between and the person never saw it", async () => {
    const w = world(await indexOf("widened"));
    await w.desk.refresh();
    expect(w.grants).toEqual({ "meeting-notes": ["task", "ai"] });
    // The person was shown the wider version when they added it, and that is the only one they ever saw.
    expect(w.shown).toEqual({ "meeting-notes": w.index?.others[0]?.isolate?.manifest.hash });
    // A narrower version, not shown to the person, is taken: what they granted narrows to the AI alone from here, and what they were shown is used up.
    w.index = await indexOf("published");
    await w.desk.refresh();
    expect(w.grants).toEqual({ "meeting-notes": ["ai"] });
    expect(w.shown).toEqual({});
    const narrow = w.pins["meeting-notes"];
    // The wider one comes back with exactly the manifest text the person once saw: it is no longer one they were shown, so it is more than the version that ran
    // asks and it waits, and the devices are told so.
    w.index = await indexOf("widened");
    expect(await w.desk.refresh()).toBe(true);
    expect(w.desk.held()).toEqual(["meeting-notes"]);
    expect(w.desk.installed()).toEqual([]);
    expect(w.desk.status()).toEqual({ "meeting-notes": { state: "held", manifest: w.index.others[0]?.isolate?.manifest.hash, sparks: { today: 0, week: 0 } } });
    expect(w.grants).toEqual({ "meeting-notes": ["ai"] });
    expect(w.pins["meeting-notes"]).toEqual(narrow);
    await expect(w.desk.run(call())).rejects.toMatchObject({ error: { code: "not_found" } });
    // Updated from a page that shows it: that is a version the person is shown now, so it is granted what it asks and runs.
    w.shown = undefined;
    expect(await w.desk.refresh()).toBe(true);
    expect(w.desk.held()).toEqual([]);
    expect(w.grants).toEqual({ "meeting-notes": ["task", "ai"] });
    expect(w.desk.status()["meeting-notes"]?.state).toBe("running");
  });

  it("keeps what the person was shown while the version they were shown stands, and takes a new bundle under that same manifest without spending it", async () => {
    const w = world(await indexOf("published"));
    await w.desk.refresh();
    const shown = { ...w.shown };
    w.index = await indexOf("fixed");
    await w.desk.refresh();
    expect(w.shown).toEqual(shown);
  });

  it("says it is off where the deployment binds no sandbox", async () => {
    const w = world(await indexOf("published"), { sandbox: undefined });
    await w.desk.refresh();
    expect(w.desk.status()["meeting-notes"]?.state).toBe("off");
  });

  it("is granted what the person was shown, never what this server's copy asks for: a manifest it was not shown is held with nothing granted", async () => {
    const stale = await indexOf("published");
    const shownHash = stale.others.find((each) => each.id === "meeting-notes")?.isolate?.manifest.hash ?? "";
    // The server's index is the widened one (asks for task as well), the person's copy of the page was the published one.
    const w = world(await indexOf("widened"));
    w.shown = { "meeting-notes": shownHash };
    expect(await w.desk.refresh()).toBe(false);
    expect(w.desk.installed()).toEqual([]);
    expect(w.desk.held()).toEqual(["meeting-notes"]);
    expect(w.grants).toEqual({});
    await expect(w.desk.run(call())).rejects.toMatchObject({ error: { code: "not_found" } });
    // Shown nothing at all (a device that sent no manifest) is the same.
    w.shown = {};
    await w.desk.refresh();
    expect(w.desk.installed()).toEqual([]);
    expect(w.grants).toEqual({});
    // Added again from a page that shows the current manifest: granted what it asks, and it runs.
    w.shown = undefined;
    expect(await w.desk.refresh()).toBe(true);
    expect(w.desk.held()).toEqual([]);
    expect(w.grants).toEqual({ "meeting-notes": ["task", "ai"] });
  });

  it("is deleted from the person's apps when the Hub withdraws it, and its grant with it", async () => {
    const w = world(await indexOf("published"));
    await w.desk.refresh();
    w.index = await indexOf("withdrawn");
    expect(await w.desk.refresh()).toBe(true);
    expect(w.removed).toEqual([["meeting-notes"]]);
    expect(w.record.apps).toEqual([]);
    expect(w.grants).toEqual({});
    expect(w.desk.installed()).toEqual([]);
    expect(w.logs.some((each) => each.event === "hubapp.withdrawn")).toBe(true);
  });

  it("goes on with the fixed bundle when only its code was withdrawn and replaced", async () => {
    const w = world(await indexOf("published"));
    await w.desk.refresh();
    const before = w.desk.key();
    w.index = await indexOf("fixed");
    expect(await w.desk.refresh()).toBe(true);
    expect(w.desk.key()).not.toBe(before);
    expect(w.removed).toEqual([]);
    expect(await w.desk.run(call())).toContain("Ship on Friday");
  });

  it("is another set to run when only its manifest changed, the code the same, so a command line built from the old one is not used again", async () => {
    const [published, widened] = [await indexOf("published"), await indexOf("widened")];
    const isolateOf = (index: HubSkills) => index.others.find((each) => each.id === "meeting-notes")?.isolate;
    expect(isolateOf(widened)?.bundle.hash).toBe(isolateOf(published)?.bundle.hash);
    const w = world(published);
    await w.desk.refresh();
    const before = w.desk.key();
    w.index = widened;
    w.shown = undefined;
    expect(await w.desk.refresh()).toBe(true);
    expect(w.grants).toEqual({ "meeting-notes": ["task", "ai"] });
    expect(w.desk.key()).not.toBe(before);
  });

  it("is another set to run when only the title the Hub gives it changed, as the command line says it", async () => {
    const index = await indexOf("published");
    const w = world(index);
    await w.desk.refresh();
    const before = w.desk.key();
    w.index = { ...index, others: index.others.map((each) => ({ ...each, title: "Minutes" })) };
    expect(await w.desk.refresh()).toBe(true);
    expect(w.desk.key()).not.toBe(before);
  });

  it("gives a call only the uses the command that makes it was built with, though the app that runs now has more", async () => {
    // Every write an app can ask for, so what reaches the sandbox is what the desk gave this call.
    const index = await indexOf("writer");
    const uses = appUses.map((api) => ({ api, why: "To do its work" }));
    const given: string[][] = [];
    const w = world(
      {
        ...index,
        others: index.others.map((each) =>
          each.isolate === undefined
            ? each
            : { ...each, isolate: { ...each.isolate, manifest: { ...each.isolate.manifest, read: { ...each.isolate.manifest.read, uses } } } },
        ),
      },
      {
        sandbox: {
          run: async (_app, _tool, _args, api) => {
            given.push(Object.keys(api).sort());
            return { text: "ok", report: NO_CALLS };
          },
        },
      },
    );
    await w.desk.refresh();
    await w.desk.run({ ...call(), uses: ["ai"] });
    await w.desk.run(call());
    expect(given[0]).toEqual(["ai", "say"]);
    expect(given[1]).toEqual(expect.arrayContaining(["ai", "journal", "notify", "propose", "say", "task", "todo"]));
  });

  it("never takes the name of a namespace the catalogue has", async () => {
    const w = world(await indexOf("published"));
    w.taken.add("meeting-notes");
    await w.desk.refresh();
    expect(w.desk.installed()).toEqual([]);
  });

  it("is not read while the head has run out for good, and not by an index that is not there", async () => {
    const w = world(await indexOf("published"));
    const stale = { ...(await indexOf("published")), head: { ...(await indexOf("published")).head, expires: NOW - 8 * 86_400_000 } };
    w.index = stale;
    await w.desk.refresh();
    expect(w.desk.installed()).toEqual([]);
    expect(w.grants).toEqual({});
    w.index = undefined;
    await w.desk.refresh();
    expect(w.desk.installed()).toEqual([]);
  });

  it("answers in fixed words when the app fails, never the app's own", async () => {
    const w = world(await indexOf("published"));
    await w.desk.refresh();
    await expect(w.desk.run(call("nothing"))).rejects.toMatchObject({ error: { code: "not_found" } });
    const broken = await w.desk.run(call("summarize", { notes: "" }));
    expect(broken).toBe("There are no notes to read.");
  });

  it("says Hub apps do not run here where the deployment binds no loader", async () => {
    const w = world(await indexOf("published"), { sandbox: undefined });
    await w.desk.refresh();
    const failure = await w.desk.run(call()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CommandError);
    expect((failure as CommandError).error).toMatchObject({ code: "unavailable", message: "Hub apps do not run on this server yet." });
  });
});

describe("an app has only the calls its manifest lists (the apps spec, rule 18)", () => {
  /** The published index with the app's manifest listing exactly `apis`: what the desk gates on is the manifest as read. */
  async function listing(apis: ("ai" | "task")[]): Promise<HubSkills> {
    const index = structuredClone(await indexOf("published"));
    const entry = index.others.find((each) => each.id === "meeting-notes");
    if (entry?.isolate === undefined) {
      throw new Error("no app");
    }
    entry.isolate.manifest.read.uses = apis.map((api) => ({ api, why: "for the test" }));
    return index;
  }

  /** A sandbox that runs no code and hands back the capability the desk would give the app, to be called as the app would call it. */
  function handing(): { sandbox: AppSandbox; given: () => AppApi } {
    let api: AppApi | undefined;
    return {
      sandbox: {
        run: async (_app, _tool, _args, given) => {
          api = given;
          return { text: "ok", report: NO_CALLS };
        },
      },
      given: () => {
        if (api === undefined) {
          throw new Error("not run");
        }
        return api;
      },
    };
  }

  it("is refused the AI unless its manifest lists it, and the host's AI is never asked", async () => {
    const taskOnly = handing();
    const w = world(await listing(["task"]), { sandbox: taskOnly.sandbox });
    await w.desk.refresh();
    await w.desk.run(call());
    await expect(taskOnly.given().ai(aiCall("i", "u"))).rejects.toBeInstanceOf(AppFailed);
    expect(w.asked).toEqual([]);

    const withAi = handing();
    const v = world(await listing(["ai"]), { sandbox: withAi.sandbox });
    await v.desk.refresh();
    await v.desk.run(call());
    expect(await withAi.given().ai(aiCall("i", "u"))).toBe(ANSWER);
    expect(v.asked).toEqual([{ instruction: "i", input: "u" }]);
  });

  it("is given a way to start a task only if its manifest lists it, and it starts the person's task", async () => {
    const aiOnly = handing();
    const w = world(await listing(["ai"]), { sandbox: aiOnly.sandbox });
    await w.desk.refresh();
    await w.desk.run(call());
    expect(aiOnly.given().task).toBeUndefined();

    const withTask = handing();
    const v = world(await listing(["ai", "task"]), { sandbox: withTask.sandbox });
    await v.desk.refresh();
    await v.desk.run(call());
    expect(await withTask.given().task?.("a brief")).toBe("Started a task.");
  });

  it("tells what its work cost whichever of the two it lists: an app that only starts tasks has a figure too", async () => {
    for (const apis of [["task"], ["ai"], ["ai", "task"]] as ("ai" | "task")[][]) {
      const w = world(await listing(apis), { sandbox: handing().sandbox });
      w.sparks = { today: 3, week: 7 };
      await w.desk.refresh();
      expect(w.desk.status()["meeting-notes"], apis.join(" and ")).toMatchObject({ state: "running", sparks: { today: 3, week: 7 } });
    }
  });

  it("may start only so many tasks a day, then stops with plain words that are not the app's own", async () => {
    const withTask = handing();
    const w = world(await listing(["task"]), { sandbox: withTask.sandbox });
    await w.desk.refresh();
    let started = 0;
    for (let at = 0; at < TASKS_A_DAY; at += 1) {
      await w.desk.run(call());
      if ((await withTask.given().task?.("a brief")) === "Started a task.") {
        started += 1;
      }
    }
    expect(started).toBe(TASKS_A_DAY);
    await w.desk.run(call());
    await expect(withTask.given().task?.("one more")).rejects.toBeInstanceOf(AppFailed);
  });
});

describe("an app's writes to the person's account (the apps spec, rule 18)", () => {
  const Writes = ["journal.write", "todo.write", "memory.propose"] as const;

  /** The published index with the app's manifest listing exactly `apis`, and its entry carrying `reviewed` (a day, or whatever a test says). */
  async function listing(apis: readonly AppUse[], reviewed = "2026-11-04"): Promise<HubSkills> {
    const index = structuredClone(await indexOf("published"));
    const entry = index.others.find((each) => each.id === "meeting-notes");
    if (entry?.isolate === undefined) {
      throw new Error("no app");
    }
    entry.isolate.manifest.read.uses = apis.map((api) => ({ api, why: "for the test" }));
    (entry as { reviewed: string }).reviewed = reviewed;
    return index;
  }

  /** A sandbox that runs no code and hands back what the desk gives the app, to be called as the app would call it. */
  function handing(): { sandbox: AppSandbox; given: () => AppApi } {
    let api: AppApi | undefined;
    return {
      sandbox: {
        run: async (_app, _tool, _args, given) => {
          api = given;
          return { text: "ok", report: NO_CALLS };
        },
      },
      given: () => {
        if (api === undefined) {
          throw new Error("not run");
        }
        return api;
      },
    };
  }

  /** The host's writers as a turn gives them, recording what each was asked to write. */
  function writers(results: { journal?: AppWriteResult; todo?: AppWriteResult; propose?: AppWriteResult } = {}) {
    const wrote: string[] = [];
    return {
      wrote,
      call: {
        ...call(),
        journal: async (words: { ask: string; done: string }) => {
          wrote.push(`journal:${words.ask}|${words.done}`);
          return results.journal ?? "done";
        },
        todo: async (title: string) => {
          wrote.push(`todo:${title}`);
          return results.todo ?? "done";
        },
        propose: async (fact: string) => {
          wrote.push(`propose:${fact}`);
          return results.propose ?? "done";
        },
      } satisfies HubAppCall,
    };
  }

  it("gives an app only the writes its manifest lists, and answers in fixed words", async () => {
    for (const use of Writes) {
      const h = handing();
      const w = world(await listing([use]), { sandbox: h.sandbox });
      const host = writers();
      await w.desk.refresh();
      await w.desk.run(host.call);
      const given = h.given();
      expect(
        Object.keys(given).filter((key) => ["journal", "todo", "propose"].includes(key)),
        use,
      ).toEqual([{ "journal.write": "journal", "todo.write": "todo", "memory.propose": "propose" }[use]]);
      expect(given.ai).toBeTypeOf("function");
    }
    const h = handing();
    const w = world(await listing([...Writes]), { sandbox: h.sandbox });
    const host = writers();
    await w.desk.refresh();
    await w.desk.run(host.call);
    expect(await h.given().journal?.("Read the notes", "Found three steps")).toBe("Done.");
    expect(await h.given().todo?.("Send the notes")).toBe("Done.");
    expect(await h.given().propose?.("Ana owns the budget")).toBe("Done.");
    expect(host.wrote).toEqual(["journal:Read the notes|Found three steps", "todo:Send the notes", "propose:Ana owns the budget"]);
    // The log holds the app and a count, never what it wrote.
    expect(w.logs.filter((each) => each.event === "hubapp.write").map((each) => each.fields)).toEqual([
      { app: "meeting-notes", kind: "journal", outcome: "done" },
      { app: "meeting-notes", kind: "todos", outcome: "done" },
      { app: "meeting-notes", kind: "facts", outcome: "done" },
    ]);
    expect(JSON.stringify(w.logs)).not.toContain("Ana");
  });

  it("gives no write to an app no one at Sylo has read: it keeps its AI, and it has no read to give", async () => {
    for (const reviewed of ["", "soon", "2026-11"]) {
      const h = handing();
      const w = world(await listing(["ai", ...Writes], reviewed), { sandbox: h.sandbox });
      const host = writers();
      await w.desk.refresh();
      await w.desk.run(host.call);
      const given = h.given();
      expect(given.journal, reviewed).toBeUndefined();
      expect(given.todo, reviewed).toBeUndefined();
      expect(given.propose, reviewed).toBeUndefined();
      expect(given.task, reviewed).toBeUndefined();
      expect(await given.ai(aiCall("i", "u"))).toBe(ANSWER);
      expect(host.wrote).toEqual([]);
    }
    // Even a reviewed app is given writes alone: nothing of the journal, the to-dos or the facts is read by it.
    const h = handing();
    const w = world(await listing(["ai", "task", ...Writes]), { sandbox: h.sandbox });
    await w.desk.refresh();
    await w.desk.run(writers().call);
    expect(Object.keys(h.given()).sort()).toEqual(["ai", "journal", "propose", "say", "task", "todo"]);
  });

  it("is refused at once when the person takes the app away, even in a call that is running", async () => {
    const h = handing();
    const w = world(await listing([...Writes]), { sandbox: h.sandbox });
    const host = writers();
    await w.desk.refresh();
    await w.desk.run(host.call);
    expect(await h.given().journal?.("a", "b")).toBe("Done.");
    // The person removes it: the record no longer lists it.
    w.record.apps = [];
    await w.desk.refresh();
    for (const attempt of [() => h.given().journal?.("c", "d"), () => h.given().todo?.("e"), () => h.given().propose?.("f")]) {
      await expect(attempt()).rejects.toBeInstanceOf(AppFailed);
    }
    expect(host.wrote).toEqual(["journal:a|b"]);
  });

  it("is refused at once when the app is updated or loses its review while a call is running", async () => {
    const h = handing();
    const w = world(await listing([...Writes]), { sandbox: h.sandbox });
    const host = writers();
    await w.desk.refresh();
    await w.desk.run(host.call);
    expect(await h.given().journal?.("a", "b")).toBe("Done.");
    // A new bundle under the same manifest: a different version from the one that began the call.
    const updated = await listing([...Writes]);
    const entry = updated.others.find((each) => each.id === "meeting-notes");
    (entry?.isolate?.bundle as { hash: string }).hash = "f".repeat(64);
    w.index = updated;
    await w.desk.refresh();
    await expect(h.given().journal?.("c", "d")).rejects.toBeInstanceOf(AppFailed);
    // The same version with its review gone: it runs on for the AI, but writes nothing.
    const again = handing();
    const unreviewed = world(await listing([...Writes]), { sandbox: again.sandbox });
    const second = writers();
    await unreviewed.desk.refresh();
    await unreviewed.desk.run(second.call);
    unreviewed.index = await listing([...Writes], "");
    await unreviewed.desk.refresh();
    await expect(again.given().todo?.("e")).rejects.toBeInstanceOf(AppFailed);
    expect(host.wrote).toEqual(["journal:a|b"]);
    expect(second.wrote).toEqual([]);
  });

  it("is refused when a newer version asks for more than the person added it with, until they update it", async () => {
    const h = handing();
    const w = world(await listing(["journal.write"]), { sandbox: h.sandbox });
    const host = writers();
    await w.desk.refresh();
    await w.desk.run(host.call);
    const wider = await listing(["journal.write", "todo.write"]);
    w.shown = Object.fromEntries([["meeting-notes", "0".repeat(64)]]);
    w.index = wider;
    await w.desk.refresh();
    expect(w.desk.status()["meeting-notes"]?.state).toBe("held");
    await expect(h.given().journal?.("a", "b")).rejects.toBeInstanceOf(AppFailed);
    expect(host.wrote).toEqual([]);
  });

  it("does not count a write that was there already, had no room or could not be made", async () => {
    for (const result of ["present", "full", "unavailable"] as const) {
      const h = handing();
      const w = world(await listing(["todo.write"]), { sandbox: h.sandbox });
      const host = writers({ todo: result });
      await w.desk.refresh();
      await w.desk.run(host.call);
      for (let at = 0; at < TODOS_A_DAY * 2; at += 1) {
        expect(await h.given().todo?.(`item ${at}`), result).not.toBe("Done.");
      }
      expect(host.wrote).toHaveLength(TODOS_A_DAY * 2);
    }
  });

  it("is told it is not available where the host has no writer, and nothing is counted", async () => {
    const h = handing();
    const w = world(await listing([...Writes]), { sandbox: h.sandbox });
    await w.desk.refresh();
    await w.desk.run(call());
    expect(await h.given().journal?.("a", "b")).toBe("That is not available here.");
    expect(await h.given().todo?.("a")).toBe("That is not available here.");
    expect(await h.given().propose?.("a")).toBe("That is not available here.");
    expect(w.desk.limits.takeWrite("meeting-notes", "journal")).toBe(true);
  });

  it("does not hold a failed writer against the app, and tells it nothing of why", async () => {
    const h = handing();
    const w = world(await listing(["journal.write"]), { sandbox: h.sandbox });
    await w.desk.refresh();
    await w.desk.run({
      ...call(),
      journal: async () => {
        throw new Error("sealed store said something private");
      },
    });
    await expect(h.given().journal?.("a", "b")).rejects.toMatchObject({ reason: "refused", message: "the app failed: refused" });
    expect(w.desk.limits.takeWrite("meeting-notes", "journal")).toBe(true);
  });
});

describe("an app that keeps failing", () => {
  /** A sandbox that fails or works as the script says, one run after another, and asks the AI `ask` times in each. */
  function scripted(script: boolean[], ask = 0): AppSandbox {
    let runs = 0;
    return {
      run: async (_app, _tool, _args, given) => {
        const works = script[runs] ?? true;
        runs += 1;
        for (let i = 0; i < ask; i += 1) {
          await given.ai(aiCall("i", "u"));
        }
        if (!works) {
          throw new AppFailed("threw");
        }
        return { text: "ok", report: { ...NO_CALLS, aiCalls: ask, tasks: 0 } };
      },
    };
  }
  const standing = (w: World) => w.desk.status()["meeting-notes"]?.state;
  const attempt = (w: World) => w.desk.run(call()).catch(() => undefined);

  it("stands failing after three runs in a row fail, and running again after one works, telling the devices each time", async () => {
    const w = world(await indexOf("published"), { sandbox: scripted([false, false, false, true]) });
    await w.desk.refresh();
    expect(standing(w)).toBe("running");
    await attempt(w);
    await attempt(w);
    expect(standing(w)).toBe("running");
    expect(w.moves).toBe(0);
    await attempt(w);
    expect(standing(w)).toBe("failing");
    expect(w.moves).toBe(1);
    // It is still the version that runs: only what the devices are told changes, and a refresh does not clear it.
    await w.desk.refresh();
    expect(standing(w)).toBe("failing");
    expect(w.desk.installed()).toHaveLength(1);
    await w.desk.run(call());
    expect(standing(w)).toBe("running");
    expect(w.moves).toBe(2);
  });

  it("counts only runs in a row: one that works between failures starts the count again", async () => {
    const w = world(await indexOf("published"), { sandbox: scripted([false, false, true, false, false]) });
    await w.desk.refresh();
    for (let i = 0; i < 5; i += 1) {
      await attempt(w);
    }
    expect(standing(w)).toBe("running");
    expect(w.moves).toBe(0);
  });

  it("starts afresh when an update brings new code", async () => {
    const w = world(await indexOf("published"), { sandbox: scripted([false, false, false]) });
    await w.desk.refresh();
    for (let i = 0; i < 3; i += 1) {
      await attempt(w);
    }
    expect(standing(w)).toBe("failing");
    w.index = await indexOf("fixed");
    await w.desk.refresh();
    expect(standing(w)).toBe("running");
  });

  it("is told with the Sparks its AI calls cost where its manifest may use them, and says nothing of them itself: the ledger that books them tells the devices", async () => {
    const w = world(await indexOf("published"), { sandbox: scripted([], 2) });
    w.sparks = { today: 5, week: 9 };
    await w.desk.refresh();
    expect(w.desk.status()["meeting-notes"]).toMatchObject({ state: "running", sparks: { today: 5, week: 9 } });
    await w.desk.run(call());
    expect(w.moves).toBe(0);
  });

  it("does not count a run the person stopped: three runs cut off by their caller leave the app standing", async () => {
    const w = world(await indexOf("published"), { sandbox: scripted([false, false, false, false, false, false, false]) });
    await w.desk.refresh();
    const stopped = { ...call(), signal: AbortSignal.abort() };
    for (let i = 0; i < 4; i += 1) {
      await w.desk.run(stopped).catch(() => undefined);
    }
    expect(standing(w)).toBe("running");
    expect(w.moves).toBe(0);
    // The same failures with no stop are the app's own.
    for (let i = 0; i < 3; i += 1) {
      await attempt(w);
    }
    expect(standing(w)).toBe("failing");
  });

  it("does not count a run that ended on Sylo's own trouble: a model that failed, or a task that could not start", async () => {
    const model = world(await indexOf("published"), { sandbox: scripted([], 1) });
    model.failure = new Error("the model is down");
    await model.desk.refresh();
    for (let i = 0; i < 4; i += 1) {
      await attempt(model);
    }
    expect(standing(model)).toBe("running");

    const asks = world(await indexOf("tasker"), {
      sandbox: {
        run: async (_app, _tool, _args, given) => {
          await given.task?.("a brief");
          return { text: "ok", report: { ...NO_CALLS, aiCalls: 0, tasks: 1 } };
        },
      },
    });
    await asks.desk.refresh();
    for (let i = 0; i < 4; i += 1) {
      await asks.desk
        .run({
          ...call(),
          startTask: () => Promise.reject(new CommandError({ code: "unavailable", message: "no task can start now" })),
        })
        .catch(() => undefined);
    }
    expect(standing(asks)).toBe("running");
  });
});

describe("the Hub's tool apps the person does not have running", () => {
  it("lists a published app as never added when the record does not list it, and as removed when the person took it out", async () => {
    const w = world(await indexOf("published"), { apps: [] });
    await w.desk.refresh();
    expect(w.desk.away()).toEqual([{ id: "meeting-notes", title: "Meeting notes", why: "never" }]);
    w.removedByPerson = { "meeting-notes": NOW };
    await w.desk.refresh();
    expect(w.desk.away()).toEqual([{ id: "meeting-notes", title: "Meeting notes", why: "removed" }]);
  });

  it("tells a removed app from one never added only for 30 days, so a person who took one out long ago is not told of it every turn", async () => {
    const w = world(await indexOf("published"), { apps: [] });
    w.removedByPerson = { "meeting-notes": NOW - 29 * 86_400_000 };
    await w.desk.refresh();
    expect(w.desk.away()).toEqual([{ id: "meeting-notes", title: "Meeting notes", why: "removed" }]);
    w.removedByPerson = { "meeting-notes": NOW - 31 * 86_400_000 };
    expect(w.desk.away()).toEqual([{ id: "meeting-notes", title: "Meeting notes", why: "never" }]);
    expect(w.desk.awayKey()).toContain(":never:");
  });

  it("lists nothing for an app that runs, and says the set changed when the person removes it", async () => {
    const w = world(await indexOf("published"));
    expect(await w.desk.refresh()).toBe(true);
    expect(w.desk.installed().map((each) => each.id)).toEqual(["meeting-notes"]);
    expect(w.desk.away()).toEqual([]);
    w.record.apps = [];
    w.removedByPerson = { "meeting-notes": NOW };
    expect(await w.desk.refresh()).toBe(true);
    expect(w.desk.away()).toEqual([{ id: "meeting-notes", title: "Meeting notes", why: "removed" }]);
  });

  it("lists nothing when the Hub's index is out of reach, so nothing is said that is not known", async () => {
    const w = world(undefined, { apps: [] });
    await w.desk.refresh();
    expect(w.desk.away()).toEqual([]);
  });
});

describe("the AI an app is given (H3b: the apps spec, rules 15 to 18)", () => {
  let versions = 0;
  const Price = '{type:"object",properties:{price:{type:"number"}}}';
  /** The published index with the app's code and manifest number replaced: the desk runs what the index holds, so this is an app of the test's own. Each is named apart so no two share an isolate. */
  async function appWith(body: string, manifest: 1 | 2 = 2): Promise<HubSkills> {
    const index = structuredClone(await indexOf("published"));
    const entry = index.others.find((each) => each.id === "meeting-notes");
    if (entry?.isolate === undefined) {
      throw new Error("no app");
    }
    versions += 1;
    const code = `import { WorkerEntrypoint } from "cloudflare:workers";\nexport default class extends WorkerEntrypoint { async run(tool, args, sylo) { ${body} } }`;
    Object.assign(entry.isolate, { bundle: { ...entry.isolate.bundle, hash: `${versions}`.padStart(64, "f"), text: code } });
    Object.assign(entry.isolate.manifest, {
      read: { manifest, tools: [{ name: "go", says: "Go", about: "Goes.", takes: [], output: 2000 }], uses: [{ api: "ai", why: "for the test" }] },
    });
    return index;
  }
  const go = (args: Record<string, string> = {}) => call("go", args);
  /** An app that catches what its AI call refuses with and answers it as `name:message`. */
  const Catching = `try { await sylo.ai.ask("find", "data", { schema: ${Price} }); return "answered"; } catch (e) { return e.name + ":" + e.message; }`;
  const standing = (w: World) => w.desk.status()["meeting-notes"]?.state;

  async function started(body: string, options: Parameters<typeof world>[1] = {}, manifest: 1 | 2 = 2): Promise<World> {
    const w = world(await appWith(body, manifest), options);
    await w.desk.refresh();
    return w;
  }

  it('ai.schema-valid: a model answering {"price": 12.5} gives the app the object', async () => {
    const w = await started(`return JSON.stringify(await sylo.ai.ask("find", "data", { schema: ${Price} }));`);
    w.answer = '{"price": 12.5}';
    expect(await w.desk.run(go())).toBe('{"price":12.5}');
    // The model was sent the schema in the strict form, and the app's words only.
    expect(w.requests).toEqual([
      {
        system: "find",
        messages: [{ role: "user", content: "data" }],
        schema: { name: "app_answer", schema: { type: "object", properties: { price: { type: "number" } }, required: ["price"], additionalProperties: false } },
      },
    ]);
  });

  it("ai.schema-invalid: an answer that is not JSON or does not match is SyloError:invalid, the app that catches it answers, and the run is ok", async () => {
    const w = await started(Catching);
    for (const bad of ['{"price":"12"}', "not json", '{"price":1,"x":2}']) {
      w.answer = bad;
      expect(await w.desk.run(go()), bad).toBe("SyloError:invalid");
    }
    const runs = w.logs.filter((each) => each.event === "hubapp.run");
    expect(runs.map((each) => each.fields.ok)).toEqual([true, true, true]);
    expect(runs.at(-1)?.fields).toMatchObject({ ai_refused: 1, ai_code: "invalid" });
    // The answer was a real call: it counts for the app's day, and was asked once.
    expect(w.asked).toHaveLength(3);
  });

  it("ai.schema-no-retry: an answer that does not match is never asked for again, so the host is asked once a call", async () => {
    const w = await started(Catching);
    w.answer = "not json";
    await w.desk.run(go());
    expect(w.requests).toHaveLength(1);
    // An app that does not catch it fails the run, still without a second request.
    const loud = await started(`return JSON.stringify(await sylo.ai.ask("find", "data", { schema: ${Price} }));`);
    loud.answer = '{"price":"x"}';
    await expect(loud.desk.run(go())).rejects.toMatchObject({ error: { message: "The app stopped before it answered." } });
    expect(loud.requests).toHaveLength(1);
  });

  it("ai.schema-subset: a schema outside the subset ends the call with no request to the model and nothing counted", async () => {
    const bad = [
      '{type:"object",properties:{a:{$ref:"#/x"}}}',
      '{type:"object",properties:{a:{type:"string",pattern:"^a"}}}',
      '{type:"string"}',
      // Depth 6: five objects deep and a leaf.
      '{type:"object",properties:{a:{type:"object",properties:{b:{type:"object",properties:{c:{type:"object",properties:{d:{type:"object",properties:{e:{type:"string"}}}}}}}}}}}',
      // 129 nodes: the root, 8 objects and 15 leaves each.
      '(() => { const leaves = {}; for (let i = 0; i < 15; i++) leaves["p" + i] = { type: "string" }; const kids = {}; for (let i = 0; i < 8; i++) kids["o" + i] = { type: "object", properties: leaves }; return { type: "object", properties: kids }; })()',
      // Over 8192 bytes: 31 properties named at full length, each with a full description.
      '(() => { const props = {}; for (let i = 0; i < 31; i++) props["n".repeat(60) + String(i).padStart(3, "0")] = { type: "string", description: "d".repeat(200) }; return { type: "object", properties: props }; })()',
    ];
    for (const schema of bad) {
      const v = await started(
        `const schema = ${schema}; try { await sylo.ai.ask("find", "data", { schema }); return "asked"; } catch (e) { return "refused:" + e.name; }`,
        { dailyAiCalls: 1 },
      );
      expect(await v.desk.run(go()), schema.slice(0, 60)).toMatch(/^refused:/u);
      expect(v.requests, schema.slice(0, 60)).toEqual([]);
      // Nothing was counted: the one call of the day is still the app's.
      expect(v.desk.limits.takeAi("meeting-notes", 1), schema.slice(0, 60)).toBe(true);
    }
  });

  it("ai.chat-shape: a conversation reaches the host as its turns in order, and a malformed one ends the call with no request", async () => {
    const w = await started(
      `return JSON.stringify(await sylo.ai.chat([{ role: "user", content: "one" }, { role: "assistant", content: "two" }, { role: "user", content: "three" }]));`,
    );
    w.answer = "fine";
    await w.desk.run(go());
    expect(w.requests).toEqual([
      {
        system: "",
        messages: [
          { role: "user", content: "one" },
          { role: "assistant", content: "two" },
          { role: "user", content: "three" },
        ],
      },
    ]);
    const malformed = [
      '[{ role: "system", content: "x" }, { role: "user", content: "y" }]',
      'Array.from({ length: 33 }, (_, i) => ({ role: i % 2 === 0 ? "user" : "assistant", content: "m" }))',
      '[{ role: "assistant", content: "x" }, { role: "user", content: "y" }]',
      '[{ role: "user", content: "x" }, { role: "assistant", content: "y" }]',
      '[{ role: "user", content: "x".repeat(24001) }]',
      '[{ role: "user", content: "x", extra: 1 }]',
      '[{ role: "user", content: "" }]',
      "[]",
      '"hello"',
    ];
    for (const messages of malformed) {
      const v = await started(`try { await sylo.ai.chat(${messages}); return "asked"; } catch (e) { return "refused:" + e.message; }`);
      const text = await v.desk.run(go()).catch(() => "ended");
      expect(text, messages.slice(0, 60)).not.toBe("asked");
      expect(v.requests, messages.slice(0, 60)).toEqual([]);
    }
  });

  it("ai.chat-shape: 32 messages are taken, and 24000 characters in all", async () => {
    const w = await started(
      `const messages = Array.from({ length: 31 }, (_, i) => ({ role: i % 2 === 0 ? "user" : "assistant", content: "m" })); messages.push({ role: "user", content: "x".repeat(24000 - 31) }); return String(await sylo.ai.chat(messages));`,
    );
    w.answer = "fine";
    expect(await w.desk.run(go())).toBe("fine");
    expect(w.requests[0]?.messages).toHaveLength(32);
  });

  it("ai.typed-codes: each refusal reaches the app as its one word, a wait as seconds, and none carries the host's or the provider's words", async () => {
    const w = await started(Catching);
    const codes: [AppAiResult, string][] = [
      [{ ok: false, code: "out_of_sparks", counts: false, sent: false }, "SyloError:out_of_sparks"],
      [{ ok: false, code: "model_unavailable", counts: false, sent: false }, "SyloError:model_unavailable"],
      [{ ok: false, code: "provider_unavailable", counts: false, sent: true }, "SyloError:provider_unavailable"],
      [{ ok: false, code: "content_refused", counts: false, sent: true }, "SyloError:content_refused"],
      [{ ok: false, code: "rate_limited", retryAfter: 30, counts: false, sent: true }, "SyloError:rate_limited retry_after=30"],
      [{ ok: false, code: "rate_limited", counts: false, sent: true }, "SyloError:rate_limited"],
      [{ ok: false, code: "too_large", counts: true, sent: true }, "SyloError:too_large"],
    ];
    for (const [result, expected] of codes) {
      w.reply = () => result;
      expect(await w.desk.run(go()), expected).toBe(expected);
    }
    // A host that threw (its own trouble) is provider_unavailable to the app, never its words.
    w.reply = undefined;
    w.failure = new Error("secret words of the host");
    expect(await w.desk.run(go())).toBe("SyloError:provider_unavailable");
    expect(JSON.stringify(w.logs)).not.toContain("secret words");
    for (const each of w.logs.filter((line) => line.event === "hubapp.run")) {
      expect(each.fields.ok).toBe(true);
    }
  });

  it("ai.loop-breaker: the ninth call of a manifest 2 tool call, the fourth of a manifest 1, is rate_limited", async () => {
    const loop = `let n = 0; try { for (let i = 0; i < 20; i++) { await sylo.ai.ask("i", "x"); n++; } } catch (e) { return n + "|" + e.name + ":" + e.message; } return "no limit"`;
    const two = await started(loop);
    expect(await two.desk.run(go())).toBe("8|SyloError:rate_limited");
    expect(two.requests).toHaveLength(8);
    const one = await started(
      `let n = 0; try { for (let i = 0; i < 20; i++) { await sylo.ai("i", "x"); n++; } } catch (e) { return n + "|" + e.name + ":" + e.message; } return "no limit"`,
      {},
      1,
    );
    expect(await one.desk.run(go())).toBe("3|SyloError:rate_limited");
  });

  it("ai.loop-breaker: the 61st call in a minute is rate_limited with the seconds until the oldest leaves, and a refusal by the account gives its place back", async () => {
    const w = await started(
      `let n = 0; try { for (let i = 0; i < 8; i++) { await sylo.ai.ask("i", "x"); n++; } } catch (e) { return n + "|" + e.message; } return n + "|ok"`,
    );
    const outcomes: string[] = [];
    for (let at = 0; at < 8; at += 1) {
      outcomes.push(await w.desk.run(go()));
    }
    // 60 calls in the first seven runs and the eighth run's first four; the 61st is refused for the minute (all at one instant: 60 s).
    expect(outcomes.slice(0, 7)).toEqual(Array(7).fill("8|ok"));
    expect(outcomes[7]).toBe("4|rate_limited retry_after=60");
    expect(w.requests).toHaveLength(60);
    // Refused by the account before they left, a thousand calls take no place in the minute.
    const sparks = await started(
      `let n = 0; try { for (let i = 0; i < 8; i++) { try { await sylo.ai.ask("i", "x"); } catch (e) { if (e.message !== "out_of_sparks") throw e; } n++; } } catch (e) { return n + "|" + e.message; } return n + "|ok"`,
    );
    sparks.reply = () => ({ ok: false, code: "out_of_sparks", counts: false, sent: false });
    for (let at = 0; at < 10; at += 1) {
      expect(await sparks.desk.run(go()), `run ${at}`).toBe("8|ok");
    }
    sparks.reply = undefined;
    sparks.answer = ANSWER;
    expect(await sparks.desk.run(go())).toBe("8|ok");
  });

  const SentRefusals: [string, AppAiResult][] = [
    ["content_refused", { ok: false, code: "content_refused", counts: false, sent: true }],
    ["provider_unavailable", { ok: false, code: "provider_unavailable", counts: false, sent: true }],
    ["a provider's rate_limited", { ok: false, code: "rate_limited", retryAfter: 5, counts: false, sent: true }],
  ];

  it.each(SentRefusals)(
    "ai.loop-breaker: an app that catches %s and asks again is refused at the 61st call in a minute, with the seconds to wait",
    async (_what, refusal) => {
      const w = await started(
        `let n = 0; try { for (let i = 0; i < 8; i++) { try { await sylo.ai.ask("i", "x"); } catch (e) { if (e.message.startsWith("rate_limited retry_after=60")) throw e; } n++; } } catch (e) { return n + "|" + e.message; } return n + "|ok"`,
      );
      w.reply = () => refusal;
      const outcomes: string[] = [];
      for (let at = 0; at < 8; at += 1) {
        outcomes.push(await w.desk.run(go()));
      }
      // 60 calls that left in the first seven runs and the eighth run's first four; the 61st is refused for the minute, and the host is never asked for it.
      expect(outcomes.slice(0, 7)).toEqual(Array(7).fill("8|ok"));
      expect(outcomes[7]).toBe("4|rate_limited retry_after=60");
      expect(w.requests).toHaveLength(60);
    },
  );

  it("ai.sent: a refusal that left keeps the run counting for neither side, and one before it left does too", async () => {
    for (const sent of [true, false]) {
      const w = await started(Catching);
      w.reply = () => ({ ok: false, code: "content_refused", counts: false, sent });
      for (let at = 0; at < 4; at += 1) {
        expect(await w.desk.run(go())).toBe("SyloError:content_refused");
      }
      expect(standing(w), `sent ${sent}`).toBe("running");
    }
  });

  it("ai.answer-cap: a manifest 2 call with no schema is cut at 24000 characters, as the manifest 1 call is", async () => {
    const w = await started(`const text = await sylo.ai.ask("i", "x"); return String(text.length);`);
    w.reply = () => ({ ok: true, text: "y".repeat(30_000) });
    expect(await w.desk.run(go())).toBe("24000");
    const chat = await started(`const text = await sylo.ai.chat([{ role: "user", content: "x" }]); return String(text.length);`);
    chat.reply = () => ({ ok: true, text: "y".repeat(30_000) });
    expect(await chat.desk.run(go())).toBe("24000");
  });

  it("ai.manifest-1-unchanged: the published app gets SyloError:out_of_sparks it does not catch, stops as it always did, and the run counts for neither side", async () => {
    const w = world(await indexOf("published"));
    await w.desk.refresh();
    w.answer = undefined;
    for (let at = 0; at < 4; at += 1) {
      await expect(w.desk.run(call())).rejects.toMatchObject({ error: { code: "unavailable", message: "The app stopped before it answered." } });
    }
    expect(standing(w)).toBe("running");
    expect(w.logs.filter((each) => each.event === "hubapp.run").at(-1)?.fields).toMatchObject({ ok: false, ai_refused: 1, ai_code: "out_of_sparks" });
    // Back to a working account, the same app answers as before.
    w.answer = ANSWER;
    expect(await w.desk.run(call())).toContain("Ship on Friday");
  });

  it("ai.no-fallback: an own model that cannot answer tells the app model_unavailable, and the run is not failing", async () => {
    const w = await started(Catching);
    w.reply = () => ({ ok: false, code: "model_unavailable", counts: false, sent: false });
    for (let at = 0; at < 4; at += 1) {
      expect(await w.desk.run(go())).toBe("SyloError:model_unavailable");
    }
    expect(standing(w)).toBe("running");
    const loud = await started(`await sylo.ai.ask("i", "x"); return "answered";`);
    loud.reply = () => ({ ok: false, code: "model_unavailable", counts: false, sent: false });
    for (let at = 0; at < 4; at += 1) {
      await loud.desk.run(go()).catch(() => undefined);
    }
    expect(standing(loud)).toBe("running");
  });

  it("stops a call the person stopped, as it always did, whatever the model answered", async () => {
    const stop = new AbortController();
    const w = await started(`await sylo.ai.ask("i", "x"); return "answered";`);
    w.reply = () => {
      stop.abort();
      return { ok: false, code: "provider_unavailable", counts: false, sent: true };
    };
    await expect(w.desk.run({ ...go(), signal: stop.signal })).rejects.toMatchObject({ error: { message: "The app took too long and was stopped." } });
    expect(standing(w)).toBe("running");
  });

  it("ai.key-absent: nothing the isolate is handed, its answers and its errors, holds the person's own key or its tail, even where the provider quotes it", async () => {
    // biome-ignore lint/security/noSecrets: a made-up key for the test, not a secret.
    const Key = "sk-or-v1-EXAMPLE-0123456789abcdef";
    const seen = `const out = []; for (const go of [() => sylo.ai.ask("i", "x"), () => sylo.ai.chat([{ role: "user", content: "x" }]), () => sylo.ai.ask("i", "x", { schema: ${Price} })]) { try { out.push(String(await go())); } catch (e) { out.push(e.name + ":" + e.message + ":" + JSON.stringify(e)); } } return JSON.stringify([out, args, tool]);`;
    for (const quoted of [
      () => new Response(JSON.stringify({ error: { code: 401, message: `Incorrect API key provided: ${Key}` } }), { status: 401 }),
      () => new Response(JSON.stringify({ error: { code: 429, message: `Rate limit for ${Key}` } }), { status: 429 }),
      () =>
        new Response(`data: ${JSON.stringify({ error: { code: 500, message: `upstream said ${Key}` } })}\n\ndata: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        }),
    ]) {
      const w = await started(seen);
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => quoted());
      vi.spyOn(console, "log").mockImplementation(() => undefined);
      const model = labelModel(
        {
          ...env,
          OPENROUTER_API_KEY: "sylo-test-key",
          MODEL_BASE_URL: "https://sylo.example.invalid/api/v1",
          own: { provider: "openrouter", model: "vendor/m", apiKey: Key, fallback: true },
        },
        () => undefined,
        "background",
        { allows: () => true, allowsOwn: () => true, record: () => undefined },
        false,
        { maxRetries: 0, retryWindowMs: 0 },
      );
      w.reply = (request) => askApp(model, true, request, 3000, signal);
      const heard = await w.desk.run(go({ note: "hello" }));
      expect(heard).toContain("SyloError");
      expect(heard).not.toContain(Key);
      expect(heard).not.toContain(Key.slice(-4));
      expect(JSON.stringify(w.logs)).not.toContain(Key.slice(-6));
      vi.restoreAllMocks();
    }
  });

  it("is given no AI object under manifest 1, and no callable under manifest 2 (the RPC shape is the version)", async () => {
    const two = await started(
      `let call = "worked"; try { await sylo.ai("i", "x"); } catch { call = "refused"; } let ask = "worked"; try { await sylo.ai.ask("i", "x"); } catch { ask = "refused"; } return call + "," + ask;`,
    );
    two.answer = "fine";
    expect(await two.desk.run(go())).toBe("refused,worked");
    const one = await started(
      `let call = "worked"; try { await sylo.ai("i", "x"); } catch { call = "refused"; } let ask = "worked"; try { await sylo.ai.ask("i", "x"); } catch { ask = "refused"; } return call + "," + ask;`,
      {},
      1,
    );
    one.answer = "fine";
    expect(await one.desk.run(go())).toBe("worked,refused");
  });
});

describe("an app says how it is doing, and stands paused when its day of AI calls is spent (the apps spec, rules 18 and 21)", () => {
  /** An app that says each line it is given, one per run, and answers the words of what the first refusal of its `say` was. */
  function saying(lines: string[], ask = 0): AppSandbox {
    let runs = 0;
    return {
      run: async (_app, _tool, _args, given) => {
        const line = lines[runs] ?? lines.at(-1) ?? "";
        runs += 1;
        for (let i = 0; i < ask; i += 1) {
          await given.ai(aiCall("i", "u"));
        }
        let out = "ok";
        try {
          await given.say?.(line);
        } catch (error) {
          out = error instanceof SyloError ? error.message : "plain error";
        }
        return { text: out, report: { ...NO_CALLS, aiCalls: ask } };
      },
    };
  }
  const says = (w: World) => w.desk.status()["meeting-notes"]?.says;
  const state = (w: World) => w.desk.status()["meeting-notes"]?.state;
  const Minute = 60_000;
  const Day = 86_400_000;

  it("status.say: keeps the first line of what it said, without invisible characters, cut to 80 code points, and an empty one clears it", async () => {
    const w = world(await indexOf("published"), {
      sandbox: saying(["  Checked\u200b 3 feeds\u202e\nthe second line", "\u200b\u2060\n", "😀".repeat(100), "a\tb\u0007c"]),
    });
    await w.desk.refresh();
    expect(says(w)).toBeUndefined();
    await w.desk.run(call());
    expect(says(w)).toBe("Checked 3 feeds");
    w.at += Minute;
    await w.desk.run(call());
    expect(says(w)).toBeUndefined();
    w.at += Minute;
    await w.desk.run(call());
    expect([...(says(w) ?? "")]).toHaveLength(80);
    expect(says(w)).toBe("😀".repeat(80));
    w.at += Minute;
    await w.desk.run(call());
    expect(says(w)).toBe("a b c");
  });

  it("status.say: a second line within the minute is rate_limited with the seconds left, and the first stays", async () => {
    const w = world(await indexOf("published"), { sandbox: saying(["first", "second"]) });
    await w.desk.refresh();
    expect(await w.desk.run(call())).toBe("ok");
    w.at += 20_000;
    expect(await w.desk.run(call())).toBe("rate_limited retry_after=40");
    expect(says(w)).toBe("first");
    w.at += 40_000;
    expect(await w.desk.run(call())).toBe("ok");
    expect(says(w)).toBe("second");
  });

  it("status.say: reaches the devices when it changes, and is refused for an app that no longer stands as the call began", async () => {
    const w = world(await indexOf("published"), { sandbox: saying(["same", "same"]) });
    await w.desk.refresh();
    await w.desk.run(call());
    expect(w.moves).toBe(1);
    w.at += Minute;
    await w.desk.run(call());
    expect(w.moves).toBe(1);
    // A call that began, then the person took the app away: its say is refused at once and nothing is kept.
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const late = world(await indexOf("published"), {
      sandbox: {
        run: async (_app, _tool, _args, given) => {
          await gate;
          await given.say?.("too late");
          return { text: "ok", report: NO_CALLS };
        },
      },
    });
    await late.desk.refresh();
    const running = late.desk.run(call());
    late.record.apps = [];
    await late.desk.refresh();
    release();
    await expect(running).rejects.toBeDefined();
    expect(late.desk.status()).toEqual({});
  });

  it("status.say: a real app says through the sandbox, as its words under its standing", async () => {
    const index = structuredClone(await indexOf("published"));
    const entry = index.others.find((each) => each.id === "meeting-notes");
    if (entry?.isolate === undefined) {
      throw new Error("no app");
    }
    const code = `import { WorkerEntrypoint } from "cloudflare:workers";\nexport default class extends WorkerEntrypoint { async run(tool, args, sylo) { await sylo.status.say("Waiting for notes"); return "ok"; } }`;
    Object.assign(entry.isolate, { bundle: { ...entry.isolate.bundle, hash: "e".repeat(64), text: code } });
    const w = world(index);
    await w.desk.refresh();
    expect(await w.desk.run(call())).toBe("ok");
    expect(w.desk.status()["meeting-notes"]).toMatchObject({ state: "running", says: "Waiting for notes" });
  });

  it("status.cleared: removal, a hold, a withdrawal, an update and 24 hours each clear what it said", async () => {
    const said = async (): Promise<World> => {
      const w = world(await indexOf("published"), { sandbox: saying(["Working"]) });
      await w.desk.refresh();
      await w.desk.run(call());
      expect(says(w)).toBe("Working");
      return w;
    };
    const removed = await said();
    removed.record.apps = [];
    await removed.desk.refresh();
    expect(removed.desk.status()).toEqual({});
    removed.record.apps = ["meeting-notes"];
    await removed.desk.refresh();
    expect(says(removed)).toBeUndefined();

    const held = await said();
    held.index = await indexOf("widened");
    await held.desk.refresh();
    expect(state(held)).toBe("held");
    expect(says(held)).toBeUndefined();
    // Updated back to a version that runs: it starts with nothing said.
    held.shown = undefined;
    await held.desk.refresh();
    expect(state(held)).toBe("running");
    expect(says(held)).toBeUndefined();

    const withdrawn = await said();
    withdrawn.index = await indexOf("withdrawn");
    await withdrawn.desk.refresh();
    expect(withdrawn.desk.status()).toEqual({});
    withdrawn.index = await indexOf("published");
    withdrawn.record.apps = ["meeting-notes"];
    await withdrawn.desk.refresh();
    expect(says(withdrawn)).toBeUndefined();

    const updated = await said();
    updated.index = await indexOf("fixed");
    await updated.desk.refresh();
    expect(state(updated)).toBe("running");
    expect(says(updated)).toBeUndefined();

    const old = await said();
    old.at += Day - 1;
    expect(says(old)).toBe("Working");
    old.at += 1;
    expect(says(old)).toBeUndefined();
  });

  it("status.cleared: the devices are told when a line they were shown goes", async () => {
    const w = world(await indexOf("published"), { sandbox: saying(["Working"]) });
    await w.desk.refresh();
    await w.desk.run(call());
    const before = w.moves;
    w.index = await indexOf("fixed");
    await w.desk.refresh();
    expect(w.moves).toBe(before + 1);
  });

  it("status.text-memory-only: what an app said is in no storage, record, grant, removal or log line", async () => {
    const marker = "zq-marker-7f3k";
    const written: string[] = [];
    const store = new Map<string, unknown>();
    const counts: CountStorage = {
      get: (key) => store.get(key),
      put: (key, value) => {
        written.push(key, JSON.stringify(value));
        store.set(key, structuredClone(value));
      },
      delete: (key) => store.delete(key),
    };
    const w = world(await indexOf("published"), { sandbox: saying([`${marker} is what I am doing`], 1), counts });
    await w.desk.refresh();
    await w.desk.run(call());
    expect(says(w)).toContain(marker);
    // A run that fails, a removal and a withdrawal write what they write; none holds the words.
    w.index = await indexOf("withdrawn");
    await w.desk.refresh();
    const everywhere = JSON.stringify([written, [...store.entries()], w.logs, w.grants, w.pins, w.removed, w.record, w.asked, w.requests]);
    expect(everywhere).not.toContain(marker);
  });
});

describe("what an app says, hardened (follow-up to the says line)", () => {
  const says = (w: World) => w.desk.status()["meeting-notes"]?.says;

  it("status.marks: a run of combining marks is cut to three, so one letter cannot draw over the rows around it, and real scripts keep theirs", () => {
    const stacked = `a${"\u0301".repeat(79)}`;
    expect(lineOf(stacked)).toBe(`a${"\u0301".repeat(3)}`);
    expect([...lineOf(`${"x\u0300\u0301\u0302\u0303\u0304".repeat(20)}`)].length).toBeLessThanOrEqual(80);
    // Hebrew with points, Arabic with vowels and Thai with a tone mark keep their marks (at most three on a letter)
    expect(lineOf("שָׁלוֹם")).toBe("שָׁלוֹם");
    expect(lineOf("مَرْحَبًا")).toBe("مَرْحَبًا");
    expect(lineOf("น้ำ")).toBe("น้ำ");
    expect(lineOf("e\u0301 caf\u00e9")).toBe("e\u0301 caf\u00e9");
    // Vietnamese typed as base letters and marks (two marks on a letter) and Hindi with vowel signs, a virama and a nasal sign keep theirs
    expect(lineOf("Tie\u0302\u0301ng Vie\u0323\u0302t")).toBe("Tie\u0302\u0301ng Vie\u0323\u0302t");
    expect(lineOf("हिन्दी भाषा में संदेश")).toBe("हिन्दी भाषा में संदेश");
    expect(lineOf("स्त्रियों की कुँवर")).toBe("स्त्रियों की कुँवर");
  });

  it("status.removed-mid-call: a say after the person removed the app is refused and keeps nothing, even before the next pass has run", async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const w = world(await indexOf("published"), {
      sandbox: {
        run: async (_app, _tool, _args, given) => {
          await gate;
          await given.say?.("still here");
          return { text: "ok", report: NO_CALLS };
        },
      },
    });
    await w.desk.refresh();
    const running = w.desk.run(call());
    // the record still lists it and the desk has not read it again, but the person's removal is known
    w.removedByPerson = { "meeting-notes": NOW };
    release();
    await expect(running).rejects.toBeDefined();
    expect(says(w)).toBeUndefined();
    w.removedByPerson = {};
    expect(says(w)).toBeUndefined();
  });
});

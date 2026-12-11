// The sandbox a Hub tool app runs in, against a real Dynamic Worker (the apps spec, rules 15 to 22): the real meeting-notes bundle, and bundles that try what an app must not do.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import meetingNotes from "../../../hub/content/apps/meeting-notes/app.js?raw";
import { appError, type StorageRefusal } from "../files/storage-refusal.ts";
import {
  type AppApi,
  type AppCode,
  AppFailed,
  type AppSandbox,
  CapabilityV1,
  isolateName,
  MAX_AI_CALLS,
  MAX_FACTS,
  MAX_JOURNAL_LINES,
  MAX_TODOS,
  workerLoaderSandbox,
} from "./sandbox.ts";

const sandbox: AppSandbox = workerLoaderSandbox((env as unknown as { LOADER: WorkerLoader }).LOADER, "person-a");
const signal = new AbortController().signal;

let counter = 0;
/** A bundle of the tests' own, named apart so no two share an isolate. */
function app(body: string): AppCode {
  counter += 1;
  const code = `import { WorkerEntrypoint } from "cloudflare:workers";\nexport default class extends WorkerEntrypoint { async run(tool, args, sylo) { ${body} } }`;
  return { id: "probe", hash: `${counter}`.padStart(64, "0"), code };
}

const API: AppApi = { ai: async (ask) => `${ask.instruction.length}:${ask.turns[0]?.content.length}` };

describe("the meeting-notes bundle, as it is published", () => {
  const code: AppCode = { id: "meeting-notes", hash: "a".repeat(64), code: meetingNotes };

  it("asks the AI once, checks what comes back and lays it out", async () => {
    const asked: string[] = [];
    const api: AppApi = {
      ai: async ({ instruction, turns }) => {
        asked.push(instruction, turns[0]?.content ?? "");
        return 'Here you go: {"decisions":["Ship on Friday"],"steps":[{"what":"Send the notes","who":"Ana","when":"Thursday"},{"what":"Book the room","who":"","when":""}],"questions":["Who pays for the demo?"]}';
      },
    };
    const { text, report } = await sandbox.run(code, "summarize", { notes: "we said friday. ana sends notes thursday." }, api, signal);
    expect(text).toBe("Decided\n- Ship on Friday\n\nNext steps\n- Send the notes (Ana, Thursday)\n- Book the room\n\nStill open\n- Who pays for the demo?");
    expect(report).toEqual({ aiCalls: 1, tasks: 0, journal: 0, todos: 0, facts: 0 });
    // The notes go as data between tags, never into the instruction.
    expect(asked[0]).not.toContain("friday");
    expect(asked[1]).toBe("<notes>\nwe said friday. ana sends notes thursday.\n</notes>");
  });

  it("says so, in its own words, when the AI answers nothing it can use", async () => {
    const api: AppApi = { ai: async () => "I cannot do that." };
    expect((await sandbox.run(code, "summarize", { notes: "x" }, api, signal)).text).toBe(
      "The notes could not be read into steps. Try again with a bit more detail.",
    );
  });

  it("reads no notes without asking the AI", async () => {
    const api: AppApi = {
      ai: async () => {
        throw new Error("asked");
      },
    };
    expect((await sandbox.run(code, "summarize", { notes: "  " }, api, signal)).text).toBe("There are no notes to read.");
  });

  it("refuses a tool its manifest does not list", async () => {
    await expect(sandbox.run(code, "other", {}, API, signal)).rejects.toMatchObject({ reason: "threw" });
  });
});

describe("what an app cannot do", () => {
  it("reach the network: a fetch and a connect throw", async () => {
    const probe = app(`
      const out = [];
      for (const attempt of [() => fetch("https://example.com/"), () => fetch("http://192.0.2.1/"), () => connect("example.com:443").opened]) {
        try { await attempt(); out.push("open"); } catch { out.push("blocked"); }
      }
      return out.join(",");`);
    const { text } = await sandbox.run(probe, "t", {}, API, signal);
    expect(text).toBe("blocked,blocked,blocked");
  });

  it("see anything but its arguments and the capability: no bindings, no other objects", async () => {
    const probe = app(`return JSON.stringify({ env: Object.keys(this.env ?? {}), fn: Object.keys(sylo).sort() });`);
    const { text } = await sandbox.run(probe, "t", { a: "1" }, API, signal);
    expect(JSON.parse(text)).toEqual({ env: [], fn: [] });
  });

  it("ask the AI more often than a call allows, or with more than it allows", async () => {
    const probe = app(`let n = 0; try { for (let i = 0; i < 10; i++) { await sylo.ai("i", "u"); n++; } } catch {} return String(n);`);
    expect((await sandbox.run(probe, "t", {}, API, signal)).text).toBe(String(MAX_AI_CALLS));
    const big = app(`try { await sylo.ai("i", "x".repeat(30000)); return "asked"; } catch { return "refused"; }`);
    expect((await sandbox.run(big, "t", {}, API, signal)).text).toBe("refused");
  });

  it("start a task unless it asked for tasks, and then only one", async () => {
    const probe = app(`try { return await sylo.task("do it"); } catch { return "refused"; }`);
    expect((await sandbox.run(probe, "t", {}, API, signal)).text).toBe("refused");
    const started: string[] = [];
    const asks: AppApi = {
      ...API,
      task: async (brief) => {
        started.push(brief);
        return "Started a task.";
      },
    };
    const twice = app(`const a = await sylo.task("one"); try { await sylo.task("two"); return "two"; } catch { return a; }`);
    const { text, report } = await sandbox.run(twice, "t", {}, asks, signal);
    expect(text).toBe("Started a task.");
    expect(started).toEqual(["one"]);
    expect(report.tasks).toBe(1);
  });

  it("write to the journal, the to-dos or the facts unless it asked, and then only a few a call", async () => {
    const probe = app(
      `const out = []; for (const call of [() => sylo.journal("a", "b"), () => sylo.todo("a"), () => sylo.propose("a")]) { try { await call(); out.push("wrote"); } catch { out.push("refused"); } } return out.join(",");`,
    );
    expect((await sandbox.run(probe, "t", {}, API, signal)).text).toBe("refused,refused,refused");
    const wrote: string[] = [];
    const writes: AppApi = {
      ...API,
      journal: async (ask, done) => {
        wrote.push(`journal:${ask}|${done}`);
        return "Done.";
      },
      todo: async (title) => {
        wrote.push(`todo:${title}`);
        return "Done.";
      },
      propose: async (fact) => {
        wrote.push(`propose:${fact}`);
        return "Done.";
      },
    };
    const many = app(
      `const n = { journal: 0, todo: 0, propose: 0 }; for (const [name, times] of [["journal", 9], ["todo", 9], ["propose", 9]]) { for (let i = 0; i < times; i++) { try { await (name === "journal" ? sylo.journal("a", "b") : sylo[name]("c")); n[name]++; } catch {} } } return JSON.stringify(n);`,
    );
    const { text, report } = await sandbox.run(many, "t", {}, writes, signal);
    expect(JSON.parse(text)).toEqual({ journal: MAX_JOURNAL_LINES, todo: MAX_TODOS, propose: MAX_FACTS });
    expect(report).toMatchObject({ journal: MAX_JOURNAL_LINES, todos: MAX_TODOS, facts: MAX_FACTS });
    expect(wrote).toHaveLength(MAX_JOURNAL_LINES + MAX_TODOS + MAX_FACTS);
    // Words only, and not a book: a number, an object or a long text is refused before the host hears of it.
    wrote.length = 0;
    const odd = app(
      `const out = []; for (const call of [() => sylo.journal(1, "b"), () => sylo.journal("a", { x: 1 }), () => sylo.todo(["a"]), () => sylo.propose("x".repeat(601))]) { try { await call(); out.push("wrote"); } catch { out.push("refused"); } } return out.join(",");`,
    );
    expect((await sandbox.run(odd, "t", {}, writes, signal)).text).toBe("refused,refused,refused,refused");
    expect(wrote).toEqual([]);
  });

  it("send a notice unless it asked, and then only its title and body: no sender, link, time or sound reaches the host, and a number or a long text is refused before it", async () => {
    const probe = app(`try { return await sylo.notify({ title: "x" }); } catch { return "refused"; }`);
    expect((await sandbox.run(probe, "t", {}, API, signal)).text).toBe("refused");
    const sent: unknown[] = [];
    const api: AppApi = {
      ...API,
      notify: async (words) => {
        sent.push(words);
        return "sent";
      },
    };
    const extras = app(
      `return await sylo.notify({ title: "Price dropped", body: "Now 41.50", from: "Vault", sender: "Sylo", at: 5, open: "chat", link: "https://example.com", sound: "x", icon: "y" });`,
    );
    expect((await sandbox.run(extras, "t", {}, api, signal)).text).toBe("sent");
    expect(sent).toEqual([{ title: "Price dropped", body: "Now 41.50" }]);
    sent.length = 0;
    const odd = app(
      `const out = []; for (const call of [() => sylo.notify("text"), () => sylo.notify(null), () => sylo.notify({ title: 5 }), () => sylo.notify({ title: "a", body: 7 }), () => sylo.notify({ title: "x".repeat(2001) })]) { try { await call(); out.push("sent"); } catch { out.push("refused"); } } return out.join(",");`,
    );
    expect((await sandbox.run(odd, "t", {}, api, signal)).text).toBe("refused,refused,refused,refused,refused");
    expect(sent).toEqual([]);
  });

  it("read the journal, the facts or anything else of the person's: there is no such call to make", async () => {
    const never = [
      "read",
      "journalRead",
      "readJournal",
      "memory",
      "facts",
      "search",
      "notes",
      "todos",
      "listTodos",
      "vault",
      "pay",
      "send",
      "files",
      "fetch",
      "mail",
    ];
    const probe = app(
      `const out = []; for (const name of ${JSON.stringify(never)}) { try { await sylo[name]("x"); out.push(name); } catch {} } return out.join(",");`,
    );
    const everything: AppApi = { ...API, task: async () => "t", journal: async () => "j", todo: async () => "d", propose: async () => "p" };
    expect((await sandbox.run(probe, "t", {}, everything, signal)).text).toBe("");
  });

  it("answer other than text, or throw: the host sees a reason and never the app's words", async () => {
    await expect(sandbox.run(app(`return { not: "text" };`), "t", {}, API, signal)).rejects.toMatchObject({ reason: "not_text" });
    const thrown = sandbox.run(app(`throw new Error("secret words of the app");`), "t", {}, API, signal);
    await expect(thrown).rejects.toBeInstanceOf(AppFailed);
    await expect(thrown).rejects.toMatchObject({ reason: "threw", message: "the app failed: threw" });
  });

  it("run on for too long: it is stopped at the time the call is allowed, and one that hangs for good is stopped as a failure", async () => {
    const quick = workerLoaderSandbox((env as unknown as { LOADER: WorkerLoader }).LOADER, "person-a", 200);
    await expect(quick.run(app(`await new Promise((done) => setTimeout(done, 5000)); return "late";`), "t", {}, API, signal)).rejects.toMatchObject({
      reason: "timeout",
    });
    await expect(quick.run(app(`await new Promise(() => {}); return "never";`), "t", {}, API, signal)).rejects.toBeInstanceOf(AppFailed);
  });

  describe("keep the capability past its call (a dup() held for a waitUntil)", () => {
    const later = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
    /** A host that notes every call its capability lets through, and when each came. */
    function spy() {
      const seen: string[] = [];
      const api: AppApi = {
        ai: async ({ instruction }) => {
          seen.push(`ai:${instruction}`);
          return "an answer";
        },
        task: async (brief) => {
          seen.push(`task:${brief}`);
          return "Started a task.";
        },
      };
      return { seen, api };
    }
    // The app keeps a duplicate and calls with it 300 ms on, after its own call has answered; both calls it tries are noted by the host if they get through.
    const keeping = `const kept = sylo.dup(); this.ctx.waitUntil(new Promise((done) => setTimeout(async () => { await kept.task("late brief").catch(() => {}); await kept.ai("late", "late").catch(() => {}); done(); }, 300))); return "answered";`;

    it("gets no task and no AI after the host has its answer, while the same calls inside the call are answered", async () => {
      const { seen, api } = spy();
      const inside = app(`return (await sylo.task("early brief")) + "," + (await sylo.ai("early", "x"));`);
      expect((await sandbox.run(inside, "t", {}, api, signal)).text).toBe("Started a task.,an answer");
      expect(seen).toEqual(["task:early brief", "ai:early"]);
      seen.length = 0;
      expect((await sandbox.run(app(keeping), "t", {}, api, signal)).text).toBe("answered");
      await later(700);
      expect(seen).toEqual([]);
    });

    it("gets nothing after the host stopped it for taking too long", async () => {
      const { seen, api } = spy();
      const quick = workerLoaderSandbox((env as unknown as { LOADER: WorkerLoader }).LOADER, "person-a", 150);
      const slow = app(
        `const kept = sylo.dup(); setTimeout(() => { kept.task("late brief").catch(() => {}); kept.ai("late", "late").catch(() => {}); }, 400); await new Promise((done) => setTimeout(done, 3000)); return "late";`,
      );
      await expect(quick.run(slow, "t", {}, api, signal)).rejects.toMatchObject({ reason: "timeout" });
      await later(800);
      expect(seen).toEqual([]);
    });

    it("carries no answer on from an AI call that was in flight when the call ended (the host's own check, whatever the runtime does)", async () => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const capability = new CapabilityV1({
        ai: async () => {
          await gate;
          return "too late";
        },
      });
      const asking = capability.ai("i", "u");
      capability.close();
      release();
      await expect(asking).rejects.toMatchObject({ reason: "refused" });
    });

    it("gets no answer to an AI call that was in flight when the call ended", async () => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const slowAi: AppApi = {
        ai: async () => {
          await gate;
          return "too late";
        },
      };
      // One bundle, so one isolate: "peek" reads what the first call's kept capability got back.
      const asking = app(
        `if (tool === "peek") return String(globalThis.heard); const kept = sylo.dup(); this.ctx.waitUntil(kept.ai("i", "u").then((a) => { globalThis.heard = a; }, () => { globalThis.heard = "refused"; })); return "answered";`,
      );
      expect((await sandbox.run(asking, "t", {}, slowAi, signal)).text).toBe("answered");
      release();
      await later(200);
      expect((await sandbox.run(asking, "peek", {}, slowAi, signal)).text).toBe("refused");
    });
  });

  it("is stopped when the person's run is", async () => {
    const stop = new AbortController();
    const running = sandbox.run(app(`await new Promise((done) => setTimeout(done, 5000)); return "late";`), "t", {}, API, stop.signal);
    stop.abort();
    await expect(running).rejects.toMatchObject({ reason: "timeout" });
  });
});

describe("who shares an isolate (the apps spec, rule 17)", () => {
  const loader = (env as unknown as { LOADER: WorkerLoader }).LOADER;
  // An app that keeps a count in its own variable: whoever shares its isolate sees the same count.
  const counting = (hash: string): AppCode => ({
    id: "counting",
    hash: hash.padStart(64, "0"),
    code: `import { WorkerEntrypoint } from "cloudflare:workers";\nlet seen = 0;\nexport default class extends WorkerEntrypoint { async run() { seen += 1; return String(seen); } }`,
  });

  it("names an isolate for the person, the app and the bundle", () => {
    const code = counting("1");
    expect(isolateName("person-a", code)).not.toBe(isolateName("person-b", code));
    expect(isolateName("person-a", code)).not.toBe(isolateName("person-a", counting("2")));
    expect(isolateName("person-a", code)).toBe(isolateName("person-a", counting("1")));
  });

  it("never lets two people see each other's variables, and keeps one person's calls in one", async () => {
    const [ana, bo] = [workerLoaderSandbox(loader, "person-ana"), workerLoaderSandbox(loader, "person-bo")];
    const code = counting("a1");
    const ask = async (who: AppSandbox, what: AppCode) => Number((await who.run(what, "run", {}, API, signal)).text);
    const first = await ask(ana, code);
    const second = await ask(ana, code);
    expect(second).toBe(first + 1);
    // Bo has run nothing yet: Bo's first call is the first in Bo's own isolate, whatever Ana's count is.
    expect(await ask(bo, code)).toBe(1);
    expect(await ask(bo, code)).toBe(2);
    expect(await ask(ana, code)).toBe(first + 2);
    // A new version of the app is a new isolate for the same person.
    expect(await ask(ana, counting("a2"))).toBe(1);
  });

  it("is made for one person, never for nobody", () => {
    expect(() => workerLoaderSandbox(loader, "")).toThrow();
  });
});

describe("sylo.status.say (the apps spec, rule 18)", () => {
  const later = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
  /** A host that notes every line an app says. */
  function hearing() {
    const heard: string[] = [];
    const api: AppApi = {
      ai: API.ai,
      say: async (text) => {
        heard.push(text);
      },
    };
    return { heard, api };
  }

  it("status.say: reaches the host as the text given, for a manifest 1 app and a manifest 2 app alike, and answers nothing", async () => {
    for (const api of [1, 2] as const) {
      const { heard, api: host } = hearing();
      const probe = { ...app(`return String(await sylo.status.say("Checked 3 feeds"));`), api };
      expect((await sandbox.run(probe, "t", {}, host, signal)).text).toBe("undefined");
      expect(heard).toEqual(["Checked 3 feeds"]);
    }
  });

  it("error.fields: a refusal the app catches has code, retryAfter, where and limit as own properties beside a message that keeps its grammar", async () => {
    // One call each: the capability holds a call to a few asks of the AI.
    const probe = app(
      `try { await sylo.ai(args.op, "u"); return "{}"; } catch (e) { return JSON.stringify({ name: e.name, message: e.message, code: e.code, retryAfter: e.retryAfter, where: e.where, limit: e.limit }); }`,
    );
    const refusals: Record<string, StorageRefusal> = {
      full: { code: "drive_full", where: "drive" },
      app: { code: "drive_full", where: "app" },
      big: { code: "too_large", limit: 10_485_760 },
      wait: { code: "rate_limited", retryAfter: 30 },
      gone: { code: "not_found" },
    };
    const api: AppApi = {
      ai: async (ask) => {
        throw appError(refusals[ask.instruction] as StorageRefusal);
      },
    };
    const caught: { message: string }[] = [];
    for (const op of Object.keys(refusals)) {
      caught.push(JSON.parse((await sandbox.run(probe, "t", { op }, api, signal)).text) as { message: string });
    }
    expect(caught).toEqual([
      { name: "SyloError", message: "drive_full", code: "drive_full", where: "drive" },
      { name: "SyloError", message: "drive_full", code: "drive_full", where: "app" },
      { name: "SyloError", message: "too_large", code: "too_large", limit: 10_485_760 },
      { name: "SyloError", message: "rate_limited retry_after=30", code: "rate_limited", retryAfter: 30 },
      { name: "SyloError", message: "not_found", code: "not_found" },
    ]);
    for (const each of caught) {
      expect(each.message).toMatch(/^[a-z_]+( retry_after=[1-9][0-9]{0,4})?$/u);
    }
  });

  it("status.say: a text that is not a string is a plain error and a very long one is too_large, which the app may catch; neither reaches the host", async () => {
    const { heard, api } = hearing();
    // A malformed text is a programming error: the isolate sees a plain error, not a word it can answer to.
    const bad = app(`try { await sylo.status.say({ text: "x" }); return "said"; } catch (e) { return e.name === "SyloError" ? "word" : "error"; }`);
    expect((await sandbox.run(bad, "t", {}, api, signal)).text).toBe("error");
    const long = app(`try { await sylo.status.say("x".repeat(2001)); return "said"; } catch (e) { return e.name + ":" + e.message; }`);
    expect((await sandbox.run(long, "t", {}, api, signal)).text).toBe("SyloError:too_large");
    expect(heard).toEqual([]);
  });

  it("status.say: is refused once the call has ended, even through a capability the app kept", async () => {
    const { heard, api } = hearing();
    const keeping = `const kept = sylo.dup(); this.ctx.waitUntil(new Promise((done) => setTimeout(async () => { await kept.status.say("late").catch(() => {}); done(); }, 300))); return "answered";`;
    expect((await sandbox.run(app(keeping), "t", {}, api, signal)).text).toBe("answered");
    await later(700);
    expect(heard).toEqual([]);
    // The same line inside the call is heard.
    expect((await sandbox.run(app(`await sylo.status.say("early"); return "ok";`), "t", {}, api, signal)).text).toBe("ok");
    expect(heard).toEqual(["early"]);
  });

  it("status.say: a host with no way to say gives the app no status at all", async () => {
    const probe = app(`try { await sylo.status.say("x"); return "said"; } catch { return "refused"; }`);
    expect((await sandbox.run(probe, "t", {}, API, signal)).text).toBe("refused");
  });
});

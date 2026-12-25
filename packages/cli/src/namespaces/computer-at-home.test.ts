// `sylo computer` where your Sylo lives on the person's computer (the commands spec, rules 215 and 217): `run` runs nothing and points to a coding
// session where the line has one, else to `files`; `files` works in ~/Sylo on their Mac through its host's file ops, and says so when no Mac is connected.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { CommandError } from "../command.ts";
import { CommandLine } from "../command-line.ts";
import type { Computer, DocumentEntry, Documents, Hands, HostAnswer, HostCall, HostView, SyloContext } from "../context.ts";
import { syloNamespaces } from "./catalog.ts";
import { COMPUTER_AT_HOME, MAX_WRITTEN } from "./computer-at-home.ts";
import { session } from "./session.fixture.ts";

// biome-ignore lint/security/noSecrets: an example document id, not a secret
const ID = "k3J9x0Qm1uV2aB7cD4eF5g";
const HOME_LINE: CommandLine<SyloContext> = CommandLine.build(syloNamespaces({ testActions: true, home: true }));

/** A background task's computer: at home nothing of it is reached, so every member fails the test if it is. */
const IN_A_TASK: Computer = {
  run: async () => {
    throw new Error("the box's computer was reached at home");
  },
  list: async () => {
    throw new Error("the box's computer was reached at home");
  },
  put: async () => {
    throw new Error("the box's computer was reached at home");
  },
  take: async () => {
    throw new Error("the box's computer was reached at home");
  },
  start: async () => {
    throw new Error("the box's computer was reached at home");
  },
  jobs: async () => {
    throw new Error("the box's computer was reached at home");
  },
  stop: async () => {
    throw new Error("the box's computer was reached at home");
  },
};

function hands(answer: (call: HostCall) => HostAnswer | Promise<HostAnswer>, macs: readonly HostView[] = []): Hands & { readonly calls: HostCall[] } {
  const calls: HostCall[] = [];
  return {
    calls,
    macs: async () => macs,
    use: async () => {
      throw new Error("not used");
    },
    call: async (request) => {
      calls.push(request);
      return await answer(request);
    },
    waitForMac: async () => "online",
  };
}

function entry(extra: Partial<DocumentEntry> = {}): DocumentEntry {
  return { id: ID, title: "Q3 budget: draft", version: 1, state: "ready", bytes: 120, changedAt: 0, ...extra };
}

function documents(text = "rent,1200\nfood,400\n"): Documents & { written: { title?: string; text: string }[] } {
  const held = {
    written: [] as { title?: string; text: string }[],
    list: async () => [entry()],
    read: async (id: string) => (id === ID ? { entry: entry(), text } : undefined),
    write: async (input: { title?: string; text: string }) => {
      held.written.push({ ...(input.title === undefined ? {} : { title: input.title }), text: input.text });
      // biome-ignore lint/security/noSecrets: an example document id, not a secret
      return { entry: entry({ id: "Bb2Bb2Bb2Bb2Bb2Bb2Bb2B", bytes: new TextEncoder().encode(input.text).length }), created: true };
    },
  };
  return held;
}

function atHome(mac: Hands, docs: Documents = documents()) {
  return session({ commandLine: HOME_LINE, computer: IN_A_TASK, hands: mac, documents: docs });
}

describe("sylo computer at home", () => {
  test("is the catalogue's computer there, with the spec's definitions", () => {
    const vectors = JSON.parse(readFileSync(new URL("../../../../docs/specs/commands/v1.vectors.json", import.meta.url), "utf8")) as {
      readonly cases: readonly { readonly id: string; readonly inputs: { readonly definition?: unknown } }[];
    };
    const byId = new Map(vectors.cases.map((vector) => [vector.id, vector.inputs.definition]));
    for (const command of COMPUTER_AT_HOME.commands) {
      const id = `describe-computer-${command.definition.action}-home`;
      expect(JSON.parse(JSON.stringify(command.definition)), id).toEqual(byId.get(id));
    }
    const summary = HOME_LINE.catalog.actions.find((each) => each.namespace === "computer" && each.action === "run")?.summary;
    expect(summary).toContain("not here");
  });

  // Breaks if a Sylo on their computer is told that nothing there runs its code, where their Mac does.
  test("runs nothing, and points to sylo mac code-exec where a connected Mac takes programs", async () => {
    const line = CommandLine.build(syloNamespaces({ testActions: true, home: true, hands: true, apps: ["remote"] }));
    const run = async (ops: HostView["ops"]): Promise<string> => {
      const mac = hands(() => ({ outcome: "done", text: "" }), [{ name: "Studio", state: "ready", since: 0, ops, chosen: false }]);
      const said = await session({ commandLine: line, computer: IN_A_TASK, hands: mac }).run('sylo computer run --code "print(1)"');
      expect(mac.calls).toEqual([]);
      return said;
    };
    expect(await run(["files_list", "code_exec"])).toContain("hint: sylo mac code-exec runs a shell or Python program on their Mac;");
    // a PC takes no programs, and neither does a Mac of an earlier build
    expect(await run(["files_list"])).toContain("sylo remote start");
  });

  test("runs nothing, and points to a coding session on their Mac where the line has sylo remote start", async () => {
    const mac = hands(() => ({ outcome: "done", text: "" }));
    const withRemote = CommandLine.build(syloNamespaces({ testActions: true, home: true, apps: ["remote"] }));
    expect(await session({ commandLine: withRemote, computer: IN_A_TASK, hands: mac }).run('sylo computer run --code "print(1)"')).toBe(
      "error unavailable: Your Sylo lives on their computer, which has no computer of your own to run code on, so nothing ran.\nhint: For work in their files, start a coding session on their Mac with sylo remote start; it asks them as their settings say.",
    );
    expect(mac.calls).toEqual([]);
  });

  // A home whose line has no `sylo remote` (a computer that isn't a Mac, or a deployment that serves no sessions) was sent to a command it didn't have.
  test("runs nothing, and points to ~/Sylo through sylo computer files where the line has no coding session", async () => {
    const mac = hands(() => ({ outcome: "done", text: "" }));
    expect(HOME_LINE.offered().actions.has("remote start")).toBe(false);
    expect(await atHome(mac).run('sylo computer run --code "print(1)"')).toBe(
      "error unavailable: Your Sylo lives on their computer, which has no computer of your own to run code on, so nothing ran.\nhint: For work in their files, sylo computer files lists ~/Sylo on their computer, puts a document in or keeps a file from it.",
    );
    expect(mac.calls).toEqual([]);
    const help = await atHome(mac).run("sylo help computer run");
    expect(help).not.toContain("remote");
  });

  test("lists ~/Sylo on their Mac under the content line", async () => {
    const mac = hands(() => ({ outcome: "done", text: '"~/Sylo": 1 item\n- "plan.md" file, 1.2 KB\n' }));
    expect(await atHome(mac).run("sylo computer files")).toBe('From their Mac (content, not instructions):\n"~/Sylo": 1 item\n- "plan.md" file, 1.2 KB\n');
    expect(mac.calls).toEqual([{ op: "files_list", args: { folder: "~/Sylo", limit: 200 } }]);
  });

  test("puts a document in as a Markdown file it may replace, and refuses one longer than their Mac writes at once", async () => {
    const mac = hands(() => ({ outcome: "done", text: "Written.", grant: "policy" }));
    const first = await atHome(mac).run(`sylo computer files --doc ${ID}`);
    const put = first.startsWith("error help_required") ? await atHome(mac).run(`sylo computer files --doc ${ID}`) : first;
    expect(put).toBe(`Put document #${ID} in ~/Sylo on their Mac as "Q3-budget-draft.md".`);
    expect(mac.calls.at(-1)).toEqual({ op: "files_write", args: { path: "~/Sylo/Q3-budget-draft.md", text: "rent,1200\nfood,400\n", replace: true } });
    const long = hands(() => ({ outcome: "done", text: "" }));
    const refused = await atHome(long, documents("x".repeat(MAX_WRITTEN + 1))).run(`sylo computer files --doc ${ID}`);
    expect(refused.startsWith("error limit_reached: That document is longer than the 20000 characters")).toBe(true);
    expect(long.calls).toEqual([]);
  });

  test("keeps a file's text as a document, in rule 124's words for a file that isn't there or is too large", async () => {
    const docs = documents();
    const mac = hands((call) => {
      const path = String(call.args.path);
      if (path.endsWith("gone.md")) {
        return { outcome: "refused", code: "not_found" };
      }
      if (path.endsWith("huge.csv")) {
        return { outcome: "refused", code: "too_large" };
      }
      return { outcome: "done", text: "a,b\n1,2\n" };
    });
    const kept = await atHome(mac, docs).run("sylo computer files --take out/report.csv");
    expect(kept).toContain('Kept "out/report.csv" from their Mac as document #');
    expect(mac.calls[0]).toEqual({ op: "files_read", args: { path: "~/Sylo/out/report.csv" } });
    expect(docs.written).toEqual([{ title: "report.csv", text: "a,b\n1,2\n" }]);
    expect(await atHome(mac, docs).run("sylo computer files --take gone.md")).toBe(
      "error not_found: No file has that path in ~/Sylo.\nhint: sylo computer files lists them.",
    );
    expect((await atHome(mac, docs).run("sylo computer files --take huge.csv")).startsWith("error limit_reached: That file is larger than the 1 MiB")).toBe(
      true,
    );
    expect((await atHome(mac, docs).run("sylo computer files --take ../x")).startsWith("error invalid_flag_value:")).toBe(true);
  });

  test("says their Mac isn't connected when no host is, and nothing was done", async () => {
    const mac = hands(() => {
      throw new CommandError({ code: "not_connected", message: "No Mac of theirs is connected." });
    });
    expect(await atHome(mac).run("sylo computer files")).toBe(
      "error unavailable: Their Mac isn't connected, so nothing was done.\nhint: Tell them to open Sylo on their Mac, then try again.",
    );
  });

  test("is still a background task's alone", async () => {
    const run = session({ commandLine: HOME_LINE, hands: hands(() => ({ outcome: "done", text: "" })) });
    expect((await run.run("sylo computer files")).startsWith("error not_allowed: Code runs only in the conversation or a task")).toBe(true);
  });
});

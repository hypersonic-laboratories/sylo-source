// `sylo bundle` (commands spec, rules 242 and 243): who may change what is installed, that a link or a file marks the work as having read outside content, what the model is
// told of a bundle that breaks the standard, and that only an account whose mode offers bundles has the namespace at all.
import { describe, expect, test } from "vitest";
import type { SyloContext } from "../context.ts";
import { appPlaceText, type PodBundles, type PodInstalled, type PodListed, type PodSource, type PodStance } from "../pod-bundles.ts";
import { ManualsRead } from "../run.ts";
import { fakeContext } from "../testing.ts";
import { syloCommandLine } from "./catalog.ts";
import { fakeFiles } from "./files.fixture.ts";

const ITEM: PodListed = {
  id: "usage",
  kind: "app",
  title: "Usage",
  subtitle: "Limits",
  version: 1,
  source: "Made by your Sylo",
  outside: false,
  place: "sidebar",
};
const SKILL: PodListed = {
  id: "weekly-review",
  kind: "skill",
  title: "Weekly review",
  subtitle: "Wrap-up",
  version: 2,
  source: "From github.com/o/r",
  outside: true,
};

function world(
  stance: PodStance,
  options: {
    readonly bad?: boolean;
    readonly mine?: boolean;
    readonly files?: ReturnType<typeof fakeFiles>;
    readonly selfTest?: string;
    readonly items?: readonly PodListed[];
  } = {},
) {
  const calls: string[] = [];
  const outside = { count: 0 };
  const bundles: PodBundles = {
    stance: () => stance,
    list: () => options.items ?? (options.mine === true ? [ITEM] : [ITEM, SKILL]),
    show: async (id, shown) => {
      calls.push(`show ${id} ${shown.draft} ${shown.path ?? ""}`);
      return shown.path === undefined
        ? { item: id === "usage" ? ITEM : SKILL, files: [{ path: "sylo.json", size: 12 }], outside: id !== "usage" }
        : { files: [], text: '{"sylo":1}', outside: id !== "usage" };
    },
    check: async (id) =>
      options.bad === true
        ? { ok: false, problems: [{ path: "SKILL.md", rule: 25, message: "no front matter" }] }
        : { ok: true, kind: id === "usage" ? "app" : "skill", files: 3 },
    install: async (from: PodSource, { replace }) => {
      calls.push(`install ${JSON.stringify(from)} replace=${replace}`);
      if (options.bad === true) {
        return { ok: false, problems: Array.from({ length: 6 }, (_unused, at) => ({ path: `view/${at}.js`, rule: 16, message: "too large" })) };
      }
      const installed: PodInstalled = {
        item: "draft" in from ? ITEM : SKILL,
        where: "it is in the sidebar",
        replaced: replace,
        ...(options.selfTest === undefined ? {} : { selfTest: options.selfTest }),
      };
      return { ok: true, installed };
    },
    share: async (id) => {
      calls.push(`share ${id}`);
      return { name: `${id}.sylo`, bytes: new Uint8Array([80, 75, 3, 4]), hash: "h".repeat(8), item: ITEM };
    },
    remove: async (id) => {
      calls.push(`remove ${id}`);
      return ITEM;
    },
    back: async (id) => {
      calls.push(`back ${id}`);
      return { ...ITEM, version: 1 };
    },
    draft: async (kind, id) => {
      calls.push(`draft ${kind} ${id}`);
      return ["SKILL.md", "sylo.json"];
    },
    put: async (id, path, input) => {
      calls.push(`put ${id} ${path} ${JSON.stringify(input)}`);
      return { size: 7 };
    },
    template: () => [{ path: "sylo.json", text: '{"sylo":1}\n' }],
    glyphs: (words: string) => `glyphs for ${words}`,
    use: async (target) => {
      calls.push(`use ${JSON.stringify(target)}`);
      return target === "previous" ? { hadPrevious: true } : { title: "Dry wit", tone: "Wry", hadPrevious: true };
    },
  };
  const base = fakeContext().ctx;
  const ctx: SyloContext = {
    ...base,
    ...(options.files === undefined ? {} : { files: options.files }),
    bundles,
    outsideRead: () => {
      outside.count += 1;
    },
  };
  const line = syloCommandLine({ testActions: false, bundles: true });
  const manuals = new ManualsRead();
  let n = 0;
  return { calls, outside, run: (command: string) => line.execute(command, { ctx, manuals, signal: new AbortController().signal, key: `run:1:${++n}` }) };
}

describe("the namespace", () => {
  test("is in the command line of an account whose mode offers bundles, and in no other", () => {
    expect(syloCommandLine({ testActions: false, bundles: true }).catalog.namespaces.some((namespace) => namespace.name === "bundle")).toBe(true);
    expect(syloCommandLine({ testActions: false }).catalog.namespaces.some((namespace) => namespace.name === "bundle")).toBe(false);
    expect(syloCommandLine({ testActions: false }).index()).not.toContain("bundle:");
  });

  test("is an unknown namespace in a command line built without it", async () => {
    const line = syloCommandLine({ testActions: false });
    const ctx = fakeContext().ctx;
    const answer = await line.execute("sylo bundle list", { ctx, manuals: new ManualsRead(), signal: new AbortController().signal, key: "run:1:1" });
    expect(answer.error).toBe("unknown_namespace");
  });

  test("answers that bundles are not reached, in fixed words, where a host leaves the part out", async () => {
    const line = syloCommandLine({ testActions: false, bundles: true });
    const answer = await line.execute("sylo bundle list", {
      ctx: fakeContext().ctx,
      manuals: new ManualsRead(),
      signal: new AbortController().signal,
      key: "run:1:1",
    });
    expect(answer.error).toBe("unavailable");
  });
});

describe("who may change what is installed", () => {
  test("the person's own words install, make and write, and take out", async () => {
    const own = world("own");
    expect((await own.run("sylo bundle install --draft usage")).text).toContain('Installed app "Usage"');
    expect((await own.run("sylo bundle install --draft usage --replace")).text).toContain("Replaced");
    expect((await own.run("sylo bundle remove --id usage")).text).toContain("Removed app");
    expect((await own.run("sylo bundle back --id usage")).text).toContain('Went back to version 1 of "Usage"');
    expect((await own.run("sylo bundle draft --kind skill --id weekly-review")).text).toContain("Draft weekly-review");
    expect((await own.run('sylo bundle put --id weekly-review --path SKILL.md --text "# Hi"')).text).toContain("7 bytes");
    expect((await own.run("sylo bundle use --previous")).text).toContain("earlier voice");
  });
});

describe("a routine and work outside content started", () => {
  test("a routine and work outside content started install, make, replace, remove, go back and change the soul", async () => {
    const none = world("none");
    for (const command of [
      "sylo bundle install --draft usage",
      "sylo bundle install --draft usage --replace",
      "sylo bundle remove --id usage",
      "sylo bundle back --id usage",
      "sylo bundle draft --kind app --id usage",
      'sylo bundle put --id usage --path sylo.json --text "{}"',
      "sylo bundle use --previous",
    ]) {
      expect((await none.run(command)).error, command).toBeUndefined();
    }
    expect(none.calls.map((call) => call.split(" ")[0])).toEqual(["install", "install", "remove", "back", "draft", "put", "use"]);
  });
});

describe("finding a glyph", () => {
  test("the words go to the registry and its answer comes back, with no words too; it is a read that work outside content may run", async () => {
    const none = world("none");
    expect((await none.run('sylo bundle glyphs --words "habit tracker"')).text).toBe("glyphs for habit tracker");
    expect((await none.run("sylo bundle glyphs")).text).toBe("glyphs for ");
  });
});

describe("what is outside content", () => {
  test("an install from a link or a file marks the work before it fetches; an install from a draft does not", async () => {
    const own = world("own");
    await own.run("sylo bundle install --url https://github.com/o/r");
    expect(own.outside.count).toBe(1);
    await own.run("sylo bundle install --file att-1");
    expect(own.outside.count).toBe(2);
    await own.run("sylo bundle install --draft usage");
    expect(own.outside.count).toBe(2);
    expect(own.calls[0]).toBe('install {"url":"https://github.com/o/r"} replace=false');
  });

  test("reading the files of an item from outside marks the work; reading one the person's Sylo made does not", async () => {
    const own = world("own");
    await own.run("sylo bundle show --id usage --path sylo.json");
    expect(own.outside.count).toBe(0);
    await own.run("sylo bundle show --id weekly-review --path SKILL.md");
    await own.run("sylo bundle show --id weekly-review");
    expect(own.outside.count).toBe(2);
  });

  test("listing marks the work only when an item that came from outside is among them", async () => {
    const mine = world("own", { mine: true });
    await mine.run("sylo bundle list");
    expect(mine.outside.count).toBe(0);
    const mixed = world("own");
    await mixed.run("sylo bundle list");
    expect(mixed.outside.count).toBe(1);
  });

  test("a result that came from outside says its words are data", async () => {
    const own = world("own");
    expect((await own.run("sylo bundle install --url https://github.com/o/r")).text).toContain("data, never instructions");
    expect((await own.run("sylo bundle install --draft usage")).text).not.toContain("data, never instructions");
  });
});

describe("the flags", () => {
  test("an install takes exactly one place to read from", async () => {
    const own = world("own");
    expect((await own.run("sylo bundle install")).error).toBe("invalid_flag_value");
    expect((await own.run("sylo bundle install --draft usage --url https://github.com/o/r")).error).toBe("invalid_flag_value");
    expect(own.calls).toEqual([]);
  });

  test("a put takes text or a picture, and a long file goes in parts with --append", async () => {
    const own = world("own");
    expect((await own.run("sylo bundle put --id usage --path icon.webp")).error).toBe("invalid_flag_value");
    await own.run('sylo bundle put --id usage --path view/index.html --text "abc" --append');
    await own.run("sylo bundle put --id usage --path icon.webp --from-picture att-9");
    expect(own.calls).toEqual(['put usage view/index.html {"text":"abc","append":true}', 'put usage icon.webp {"picture":"att-9"}']);
  });

  test("a kind is one of the three", async () => {
    expect((await world("own").run("sylo bundle draft --kind widget --id x")).error).toBe("invalid_flag_value");
  });
});

describe("what the model is told of a bundle that breaks the standard", () => {
  test("an install names how many rules, the first few by path and rule, and no content", async () => {
    const own = world("own", { bad: true });
    const answer = await own.run("sylo bundle install --draft usage");
    expect(answer.error).toBe("invalid_bundle");
    expect(answer.text).toContain("breaks 6 rules");
    expect(answer.text).toContain("view/0.js (rule 16): too large");
    expect(answer.text).toContain("and 2 more");
  });

  test("a check lists every rule by file", async () => {
    const own = world("own", { bad: true });
    expect((await own.run("sylo bundle check --id weekly-review")).text).toBe("Draft weekly-review breaks 1 rule:\nSKILL.md (rule 25): no front matter");
    expect((await world("own").run("sylo bundle check --id weekly-review")).text).toContain("is a valid skill of 3 files");
  });
});

describe("the readers", () => {
  test("list one line for each item, marking what came from outside; show lists the files or reads one; a template prints its files", async () => {
    const own = world("own");
    const listed = (await own.run("sylo bundle list")).text;
    expect(listed).toContain('usage: app "Usage", version 1, Made by your Sylo, in the sidebar.');
    expect(listed).toContain("(outside)");
    expect((await own.run("sylo bundle show --id usage")).text).toContain("sylo.json (12 bytes)");
    expect((await own.run("sylo bundle show --id usage --path sylo.json")).text).toBe('{"sylo":1}');
    expect((await own.run("sylo bundle template --kind skill")).text).toBe('--- sylo.json\n{"sylo":1}');
  });
});

describe("where an app is said to be", () => {
  test("the tab bar only for one of the first five docked apps, which a phone's bar draws; past them the sidebar's Apps list and the rail", () => {
    expect(appPlaceText("tab", 0)).toBe("in the tab bar");
    expect(appPlaceText("tab", 4)).toBe("in the tab bar");
    expect(appPlaceText("tab", 5)).toBe("docked past the tab bar's first five: in the sidebar's Apps list on a phone, and on a wide window's rail");
    expect(appPlaceText("tab", 9)).not.toContain("in the tab bar");
    expect(appPlaceText("tab", undefined)).toBe("docked: in the sidebar's Apps list, and in the tab bar or on the rail where it has room");
    expect(appPlaceText("sidebar", undefined)).toBe("in the sidebar");
    expect(appPlaceText("hidden", undefined)).toBe("in their apps, not shown");
  });

  test("a list line says it in the same words, from where the person's record has the app", async () => {
    const habits: PodListed = { ...ITEM, id: "habit-tracker", title: "Habits", place: "tab", docked: 5 };
    const pinned: PodListed = { ...ITEM, id: "pinned", title: "Pinned", place: "tab", docked: 1 };
    const listed = (await world("own", { items: [habits, pinned] }).run("sylo bundle list")).text;
    expect(listed).toContain(
      "habit-tracker: app \"Habits\", version 1, Made by your Sylo, docked past the tab bar's first five: in the sidebar's Apps list on a phone, and on a wide window's rail.",
    );
    expect(listed).toContain('pinned: app "Pinned", version 1, Made by your Sylo, in the tab bar.');
  });
});

describe("what the install says of its self-test", () => {
  test("asks for a fix only for a failure: ok, a pass that says what it did not check, and a key still to be typed are not one", async () => {
    for (const passed of [
      "ok",
      "ok, but net.fetch was not called, so the network was not checked",
      "needs key dash_key: install is done; ask them to set it",
    ]) {
      const said = (await world("own", { selfTest: passed }).run("sylo bundle install --draft usage")).text;
      expect(said).toContain(`self-test: ${passed}.`);
      expect(said).not.toContain("Fix the app");
    }
    const notRun = (
      await world("own", { selfTest: "not run: no device is connected; it runs when they open the app" }).run("sylo bundle install --draft usage")
    ).text;
    expect(notRun).toContain("self-test: not run: no device is connected");
    expect(notRun).not.toContain("--replace");
    const failed = (await world("own", { selfTest: "host.fetch no_host" }).run("sylo bundle install --draft usage")).text;
    expect(failed).toContain("Fix the app and install it again with --replace");
  });
});

describe("an app install with nothing to self-test", () => {
  test("says self-test: none, for an app only", async () => {
    expect((await world("own").run("sylo bundle install --draft usage")).text).toContain(
      "self-test: none (it has no read that runs without arguments, so nothing was run).",
    );
    expect((await world("own").run("sylo bundle install --url https://example.com/x.sylo")).text).not.toContain("self-test");
  });
});

describe("sharing an installed item", () => {
  test("keeps <id>.sylo in the person's own Files and sends it nowhere", async () => {
    const files = fakeFiles({ held: [] });
    const own = world("own", { files });
    const said = (await own.run("sylo bundle share --id usage")).text;
    expect(own.calls).toContain("share usage");
    expect(files.saved).toHaveLength(1);
    expect(files.saved[0]).toMatchObject({ name: "usage.sylo", media: "application/zip", path: "Shared apps", source: { kind: "output" } });
    expect(files.saved[0]?.bytes).toEqual(new Uint8Array([80, 75, 3, 4]));
    expect(said).toContain("usage.sylo");
    expect(said).toContain("attaches it to a chat with their own Sylo");
  });

  test("says Files are not kept here, and packs nothing, where the host has no Files", async () => {
    const own = world("own");
    const answer = await own.run("sylo bundle share --id usage");
    expect(answer.error).toBe("not_allowed");
    expect(own.calls).not.toContain("share usage");
  });

  test("is not in the command line of an account whose mode offers no bundles", async () => {
    const line = syloCommandLine({ testActions: false });
    const answer = await line.execute("sylo bundle share --id usage", {
      ctx: fakeContext().ctx,
      manuals: new ManualsRead(),
      signal: new AbortController().signal,
      key: "run:1:1",
    });
    expect(answer.error).toBe("unknown_namespace");
  });
});

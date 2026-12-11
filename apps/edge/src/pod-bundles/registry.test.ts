// The pod bundles' registry (commands spec rules 242 and 243; apps spec rule 23; invariant 4): what an install, a replace and a removal write, and above all what they never
// write: no first-party app moved, no grant, no profile but a soul's, and nothing left behind by a refusal.
import { SKILL_PACK } from "@sylo/loop/skill-pack";
import { DEFAULT_APPS, DEFAULT_SAVED_SKILLS, MAX_APPS } from "@sylo/protocol/client/apps";
import { describe, expect, it } from "vitest";
import { AppsDesk } from "../apps-record/desk.ts";
import type { KeptApps } from "../apps-record/record.ts";
import { DRAFT_DAYS, MAX_DRAFTS, MAX_INSTALLS_A_DAY, PodRefusal, PodRegistry, type RefusalCode } from "./registry.ts";
import { PodStore } from "./store.ts";
import { bundleOf, MapKv, ScramblingSealer } from "./test-rig.ts";

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 10, 11, 12);

function rig(options: { readonly profile?: string | null | undefined; readonly record?: KeptApps } = {}) {
  const live = {
    clock: START,
    kept: options.record as KeptApps | undefined,
    profile: (options.profile === undefined && "profile" in options ? undefined : (options.profile ?? null)) as string | null | undefined,
    wiped: [] as string[],
    announced: 0,
    applied: [] as (string | null)[],
  };
  const apps = new AppsDesk({
    store: {
      get: async () => live.kept,
      set: async (kept) => {
        live.kept = kept;
      },
    },
    ready: () => true,
    now: () => live.clock,
    broadcast: () => undefined,
    rekey: () => undefined,
    failed: (error) => {
      throw error;
    },
  });
  const kv = new MapKv();
  const sealer = new ScramblingSealer();
  const registry = new PodRegistry({
    store: new PodStore({ kv, sealer, failed: (error) => void error }),
    now: () => live.clock,
    apps: { add: (app, place) => apps.podApp(app, place), remove: (app) => apps.podApp(app, null), seat: (app) => apps.seat(app) },
    soul: {
      current: () => live.profile,
      apply: async (text) => {
        live.applied.push(text);
        live.profile = text;
        return true;
      },
    },
    wipeApp: async (app) => void live.wiped.push(app),
    announce: () => {
      live.announced += 1;
    },
    failed: (error) => {
      throw error;
    },
    log: () => undefined,
  });
  return { registry, apps, live, kv, sealer };
}

async function refused(work: Promise<unknown>): Promise<RefusalCode | undefined> {
  try {
    await work;
  } catch (error) {
    if (error instanceof PodRefusal) {
      return error.code;
    }
    throw error;
  }
  return undefined;
}

const made = { from: "made" } as const;
const skillFiles = (id: string) => bundleOf("skill", { id });
const appFiles = (id: string, big = 0) => {
  const files = bundleOf("app", { id });
  if (big > 0) {
    files["view/data.json"] = new TextEncoder().encode(`[${"1,".repeat(big / 2 - 1)}1]`);
  }
  return files;
};
/** `skill-aa`, `skill-ab` and so on: distinct valid ids. */
const nth = (n: number): string => `skill-${String.fromCharCode(97 + Math.floor(n / 26))}${String.fromCharCode(97 + (n % 26))}`;
const entries = (live: { kept: KeptApps | undefined }) => (live.kept?.apps ?? []).map((entry) => `${entry.app}:${entry.place}`);

describe("installing an app", () => {
  it("adds its a- entry at the manifest's place and changes nothing else in the record: no first-party app moved, no grant, pin or marker touched", async () => {
    const grants = { tools: ["notify"] } as unknown as NonNullable<KeptApps["grants"]>;
    const record: KeptApps = {
      v: 1,
      apps: DEFAULT_APPS.map((entry) => ({ ...entry })),
      saved: ["x"],
      seeded: [...DEFAULT_SAVED_SKILLS],
      grants,
      shown: {},
      pins: {},
      at: 1,
    };
    const { registry, live } = rig({ record });
    const before = entries(live);
    const done = await registry.install({ files: appFiles("usage"), source: made, outside: false, replace: false });
    expect(done.ok).toBe(true);
    expect(entries(live)).toEqual([...before, "a-usage:sidebar"]);
    expect(live.kept?.grants).toEqual(grants);
    expect(live.kept?.saved).toEqual(["x"]);
    expect(live.kept?.apps?.[0]).toEqual({ app: "chat", place: "tab" });
    expect(live.announced).toBe(1);
  });

  it("starts from the default list when the person's devices have set none, and lists chat first and a tab", async () => {
    const { registry, live } = rig();
    expect(live.kept).toBeUndefined();
    await registry.install({ files: appFiles("usage"), source: made, outside: false, replace: false });
    expect(entries(live)).toEqual([...DEFAULT_APPS.map((entry) => `${entry.app}:${entry.place}`), "a-usage:sidebar"]);
  });

  it("keeps the place the person gave an app when it is replaced, and replaces only with --replace", async () => {
    const { registry, apps, live } = rig();
    await registry.install({ files: appFiles("usage"), source: made, outside: false, replace: false });
    await apps.change({ apps: (apps.record?.apps ?? []).map((entry) => (entry.app === "a-usage" ? { ...entry, place: "tab" as const } : entry)) });
    expect(await refused(registry.install({ files: appFiles("usage"), source: made, outside: false, replace: false }))).toBe("exists");
    const next = bundleOf("app", { id: "usage", version: 2 });
    const done = await registry.install({ files: next, source: made, outside: false, replace: true });
    expect(done.ok && done.replaced).toBe(true);
    expect(entries(live)).toContain("a-usage:tab");
    expect(registry.list().map((item) => `${item.id}:${item.version}`)).toEqual(["usage:2"]);
  });

  it("is refused, with nothing stored, when the record already lists as many apps as it may", async () => {
    const full: KeptApps = {
      v: 1,
      apps: [...DEFAULT_APPS, ...Array.from({ length: MAX_APPS - DEFAULT_APPS.length }, (_, n) => ({ app: `a-pre${n}`, place: "hidden" as const }))],
      saved: [],
      at: 1,
    };
    const { registry, kv } = rig({ record: full });
    expect(await refused(registry.install({ files: appFiles("usage"), source: made, outside: false, replace: false }))).toBe("limit_reached");
    expect(registry.list()).toEqual([]);
    expect([...kv.list({ prefix: "podb.f." })]).toEqual([]);
  });
});

describe("taking an item out", () => {
  it("removes an app's entry, its files and what it kept, and leaves every other entry as it was", async () => {
    const { registry, live, kv } = rig();
    await registry.install({ files: appFiles("usage"), source: made, outside: false, replace: false });
    await registry.install({ files: appFiles("habits"), source: made, outside: false, replace: false });
    await registry.remove("usage");
    expect(live.wiped).toEqual(["a-usage"]);
    expect(entries(live)).toEqual([...DEFAULT_APPS.map((entry) => `${entry.app}:${entry.place}`), "a-habits:sidebar"]);
    expect(registry.list().map((item) => item.id)).toEqual(["habits"]);
    expect(await refused(registry.remove("usage"))).toBe("not_found");
    expect([...kv.list({ prefix: "podb.f." })].length).toBeGreaterThan(0);
    await registry.remove("habits");
    expect([...kv.list({ prefix: "podb.f." })]).toEqual([]);
  });

  it("cannot take a first-party app out through the apps writer, nor write an id that is not a pod app's", async () => {
    const { apps, live } = rig();
    await apps.change({ apps: DEFAULT_APPS.map((entry) => ({ ...entry })) });
    for (const id of ["chat", "tasks", "remote", "a_x", "a-"]) {
      expect(await apps.podApp(id, null)).toBe("unreadable");
      expect(await apps.podApp(id, "tab")).toBe("unreadable");
    }
    expect(entries(live)).toEqual(DEFAULT_APPS.map((entry) => `${entry.app}:${entry.place}`));
  });
});

describe("a soul", () => {
  const soul = (id: string, text: string) => withText(id, text);
  function withText(id: string, text: string): Record<string, Uint8Array> {
    const files = bundleOf("soul", { id });
    files["SOUL.md"] = new TextEncoder().encode(text);
    return files;
  }

  it("applies at once, keeps the voice before it, and is told as the one in use", async () => {
    const { registry, live } = rig({ profile: "Old voice, plain." });
    const done = await registry.install({
      files: soul("dry-wit", "Dry and brief."),
      source: { from: "url", url: "https://example.com/dry.sylo" },
      outside: true,
      replace: false,
    });
    expect(done.ok && done.soul).toEqual({ tone: expect.any(String), hadPrevious: true });
    expect(live.profile).toBe("Dry and brief.");
    expect(registry.frameItems().find((item) => item.id === "dry-wit")).toMatchObject({ active: true, outside: true, source: "url" });
    expect(registry.hasPreviousSoul()).toBe(true);
  });

  it("goes back to the old voice when asked, and again to the new one", async () => {
    const { registry, live } = rig({ profile: "Old voice, plain." });
    await registry.install({ files: soul("dry-wit", "Dry and brief."), source: made, outside: false, replace: false });
    await registry.use("previous");
    expect(live.profile).toBe("Old voice, plain.");
    expect(registry.soulInUse()).toBeUndefined();
    await registry.use({ id: "dry-wit" });
    expect(live.profile).toBe("Dry and brief.");
    expect(registry.soulInUse()).toBe("dry-wit");
  });

  it("always goes back to the default voice by id, however many souls came between", async () => {
    const { registry, live } = rig({ profile: "Old voice, plain." });
    await registry.install({ files: soul("dry-wit", "Dry and brief."), source: made, outside: false, replace: false });
    await registry.install({ files: soul("pirate", "Arr, matey."), source: made, outside: false, replace: false });
    await registry.use("previous");
    expect(live.profile).toBe("Dry and brief.");
    await registry.use({ id: "pirate" });
    expect(await registry.use({ id: "default" })).toMatchObject({ restored: true, isDefault: true });
    expect(live.profile).toBe("Old voice, plain.");
    expect(registry.soulInUse()).toBeUndefined();
    await registry.use({ id: "dry-wit" });
    await registry.use({ id: "default" });
    expect(live.profile).toBe("Old voice, plain.");
  });

  it("keeps the id default for the built-in voice", async () => {
    const { registry } = rig({ profile: "Old voice, plain." });
    expect(await refused(registry.install({ files: soul("default", "Dry and brief."), source: made, outside: false, replace: false }))).toBe("id_taken");
  });

  it("takes the soul in use out back to the default voice, not the soul before it", async () => {
    const { registry, live } = rig({ profile: "Old voice, plain." });
    await registry.install({ files: soul("dry-wit", "Dry and brief."), source: made, outside: false, replace: false });
    await registry.install({ files: soul("pirate", "Arr, matey."), source: made, outside: false, replace: false });
    await registry.remove("pirate");
    expect(live.profile).toBe("Old voice, plain.");
  });

  it("restores the voice before it when the soul in use is taken out, and the default when there was none", async () => {
    const { registry, live } = rig({ profile: null });
    await registry.install({ files: soul("dry-wit", "Dry and brief."), source: made, outside: false, replace: false });
    await registry.remove("dry-wit");
    expect(live.profile).toBeNull();
    expect(registry.soulInUse()).toBeUndefined();
  });

  it("is stored and not applied, and the install refused, while the profile is not known", async () => {
    const { registry, live } = rig({ profile: undefined });
    expect(await refused(registry.install({ files: soul("dry-wit", "Dry and brief."), source: made, outside: false, replace: false }))).toBe("unavailable");
    expect(registry.list()).toEqual([]);
    expect(live.applied).toEqual([]);
  });

  it("is not applied again, and the voice before it not lost, when the same text is installed again", async () => {
    const { registry, live } = rig({ profile: "Old voice, plain." });
    await registry.install({ files: soul("dry-wit", "Dry and brief."), source: made, outside: false, replace: false });
    await registry.install({ files: soul("dry-wit", "Dry and brief."), source: made, outside: false, replace: true });
    expect(live.applied).toEqual(["Dry and brief."]);
    await registry.use("previous");
    expect(live.profile).toBe("Old voice, plain.");
  });
});

describe("the caps", () => {
  it("hold 48 items, 4 drafts and 30 installs a day, and refuse the next with nothing written", async () => {
    const { registry, live } = rig();
    const ids = Array.from({ length: 49 }, (_, n) => nth(n));
    let at = 0;
    for (const id of ids.slice(0, 48)) {
      if (at > 0 && at % MAX_INSTALLS_A_DAY === 0) {
        live.clock += DAY;
      }
      expect((await registry.install({ files: skillFiles(id), source: made, outside: false, replace: false })).ok).toBe(true);
      at += 1;
    }
    expect(await refused(registry.install({ files: skillFiles(ids[48] as string), source: made, outside: false, replace: false }))).toBe("limit_reached");
    expect(registry.list()).toHaveLength(48);
    for (let n = 0; n < MAX_DRAFTS; n += 1) {
      await registry.draft("skill", `draft-${String.fromCharCode(97 + n)}`, false);
    }
    expect(await refused(registry.draft("skill", "draft-z", false))).toBe("limit_reached");
  });

  it("stops a thirty-first install in one day, and takes installs again the next", async () => {
    const { registry, live } = rig();
    for (let n = 0; n < MAX_INSTALLS_A_DAY; n += 1) {
      await registry.install({ files: skillFiles(nth(n)), source: made, outside: false, replace: false });
    }
    expect(await refused(registry.install({ files: skillFiles("skill-zz"), source: made, outside: false, replace: false }))).toBe("rate_limited");
    live.clock += DAY;
    expect((await registry.install({ files: skillFiles("skill-zz"), source: made, outside: false, replace: false })).ok).toBe(true);
  });

  it("holds 16 MiB of bundles in all", async () => {
    const { registry } = rig();
    let refusal: RefusalCode | undefined;
    for (let n = 0; n < 20 && refusal === undefined; n += 1) {
      refusal = await refused(
        registry.install({ files: appFiles(`big-${String.fromCharCode(97 + n)}`, 1_000_000 + n), source: made, outside: false, replace: false }),
      );
    }
    expect(refusal).toBe("limit_reached");
    expect(registry.list().length).toBeGreaterThan(10);
    expect(registry.list().length).toBeLessThan(18);
  });

  it("refuses an id that is another kind's, and a bundle that breaks the standard, storing nothing", async () => {
    const { registry, kv } = rig();
    await registry.install({ files: skillFiles("shared"), source: made, outside: false, replace: false });
    expect(await refused(registry.install({ files: appFiles("shared"), source: made, outside: false, replace: true }))).toBe("id_taken");
    const { "SKILL.md": _gone, ...broken } = bundleOf("skill");
    const result = await registry.install({ files: broken, source: made, outside: false, replace: false });
    expect(result.ok).toBe(false);
    expect(registry.list().map((item) => item.id)).toEqual(["shared"]);
    expect([...kv.list({ prefix: "podb.f." })].length).toBe(1);
  });
});

/** A SKILL.md in the layout of the bundle standard (rule 45), under the title "Weekly review". */
const LAYOUT_BODY = [
  "# Weekly review",
  "Look back over the week.",
  "## Before you start\n\nRead the week.",
  "## Look back\n\nSay what got done.",
  "## Ask\n\nNothing.",
  "## Done when\n\nThey have the summary.",
  "## Sources\n\nTheir tasks.",
  "## Better results\n\nKeep it short.",
  "",
].join("\n\n");

describe("a draft", () => {
  it("starts from the template with its id set, takes files, checks, installs and is then gone; files outside the layout are refused", async () => {
    const { registry } = rig();
    expect(await registry.draft("skill", "weekly-review", false)).toContain("SKILL.md");
    expect((await registry.checkDraft("weekly-review")).ok).toBe(true);
    await registry.put("weekly-review", "SKILL.md", { bytes: new TextEncoder().encode(LAYOUT_BODY), append: false }, false);
    await registry.put("weekly-review", "SKILL.md", { bytes: new TextEncoder().encode("More.\n"), append: true }, false);
    expect(new TextDecoder().decode(registry.draftFiles("weekly-review")?.["SKILL.md"])).toBe(`${LAYOUT_BODY}More.\n`);
    expect((await registry.checkDraft("weekly-review")).ok).toBe(true);
    expect(await refused(registry.put("weekly-review", "../evil", { bytes: new Uint8Array(1), append: false }, false))).toBe("bad_path");
    expect(await refused(registry.put("weekly-review", "notes/extra.txt", { bytes: new Uint8Array(1), append: false }, false))).toBe("bad_path");
    expect(await refused(registry.put("nothing", "SKILL.md", { bytes: new Uint8Array(1), append: false }, false))).toBe("not_found");
    const files = registry.draftFiles("weekly-review") as Record<string, Uint8Array>;
    const done = await registry.install({ files, source: made, outside: false, replace: false }, "weekly-review");
    expect(done.ok).toBe(true);
    expect(registry.drafts()).toEqual([]);
    expect(registry.draftFiles("weekly-review")).toBeUndefined();
  });

  it("reports a broken draft by file and rule, never by content, and drops after seven days untouched", async () => {
    const { registry, live } = rig();
    await registry.draft("skill", "weekly-review", false);
    await registry.put("weekly-review", "SKILL.md", { bytes: new TextEncoder().encode("---\nfront: matter\n---\nsecret words"), append: false }, false);
    const checked = await registry.checkDraft("weekly-review");
    expect(checked.ok).toBe(false);
    expect(JSON.stringify(checked)).not.toContain("secret words");
    live.clock += (DRAFT_DAYS + 1) * DAY;
    expect(registry.drafts()).toEqual([]);
  });

  it("is outside content once any file of it was written in work that had read some", async () => {
    const { registry } = rig();
    await registry.draft("skill", "weekly-review", false);
    expect(registry.draftOutside("weekly-review")).toBe(false);
    await registry.put("weekly-review", "SKILL.md", { bytes: new TextEncoder().encode("# Weekly"), append: false }, true);
    expect(registry.draftOutside("weekly-review")).toBe(true);
  });
});

describe("the queue", () => {
  it("takes two installs in flight one after the other, so neither is lost", async () => {
    const { registry } = rig();
    await Promise.all(["skill-a", "skill-b", "skill-c"].map((id) => registry.install({ files: skillFiles(id), source: made, outside: false, replace: false })));
    expect(registry.list().map((item) => item.id)).toEqual(["skill-a", "skill-b", "skill-c"]);
  });

  it("refuses with locked, and writes nothing, while no key is held", async () => {
    const { registry, sealer, kv } = rig();
    await registry.install({ files: skillFiles("skill-a"), source: made, outside: false, replace: false });
    sealer.unlocked = false;
    const before = JSON.stringify([...kv.map.keys()]);
    expect(await refused(registry.install({ files: skillFiles("skill-b"), source: made, outside: false, replace: false }))).toBe("locked");
    expect(await refused(registry.remove("skill-a"))).toBe("locked");
    expect(JSON.stringify([...kv.map.keys()])).toBe(before);
  });
});

describe("the built-in skills the person turned off", () => {
  const [first, second] = SKILL_PACK.map((skill) => skill.id) as [string, string];

  it("keeps a sorted, distinct list in the same sealed record, and turning one back on removes it", async () => {
    const { registry, kv } = rig();
    expect(registry.builtinOff()).toEqual([]);
    await registry.setBuiltin(second, false);
    await registry.setBuiltin(first, false);
    await registry.setBuiltin(first, false);
    expect(registry.builtinOff()).toEqual([first, second].sort());
    await registry.setBuiltin(first, true);
    expect(registry.builtinOff()).toEqual([second]);
    await registry.setBuiltin(second, true);
    expect(registry.builtinOff()).toEqual([]);
    expect([...kv.map.keys()]).toEqual(["podb.reg"]);
  });

  it("keeps the id sealed: its bytes are not in the stored value under a sealer, and are where there is none", async () => {
    const sealed = rig();
    await sealed.registry.setBuiltin(first, false);
    const bytes = (value: unknown) => new TextDecoder().decode(value as Uint8Array);
    expect(bytes(sealed.kv.map.get("podb.reg"))).not.toContain(first);
    const kv = new MapKv();
    const open = new PodRegistry({
      store: new PodStore({ kv, sealer: undefined, failed: (error) => void error }),
      now: () => START,
      apps: { add: async () => "kept", remove: async () => "kept", seat: () => undefined },
      soul: { current: () => null, apply: async () => true },
      wipeApp: async () => undefined,
      announce: () => undefined,
      failed: (error) => {
        throw error;
      },
      log: () => undefined,
    });
    await open.setBuiltin(first, false);
    expect(bytes(kv.map.get("podb.reg"))).toContain(first);
  });

  it("round trips under the sealer, through a new registry over the same store", async () => {
    const { registry, kv, sealer } = rig();
    await registry.setBuiltin(first, false);
    const again = new PodRegistry({
      store: new PodStore({ kv, sealer, failed: (error) => void error }),
      now: () => START,
      apps: { add: async () => "kept", remove: async () => "kept", seat: () => undefined },
      soul: { current: () => null, apply: async () => true },
      wipeApp: async () => undefined,
      announce: () => undefined,
      failed: (error) => {
        throw error;
      },
      log: () => undefined,
    });
    expect(again.builtinOff()).toEqual([first]);
  });

  it("refuses an id the build does not have, and writes nothing", async () => {
    const { registry, kv } = rig();
    await registry.setBuiltin(first, false);
    const before = JSON.stringify([...kv.map.entries()].map(([key, value]) => [key, [...(value as Uint8Array)]]));
    expect(await refused(registry.setBuiltin("no-such-skill", false))).toBe("not_found");
    expect(JSON.stringify([...kv.map.entries()].map(([key, value]) => [key, [...(value as Uint8Array)]]))).toBe(before);
  });

  it("refuses with locked while no key is held, and writes nothing", async () => {
    const { registry, sealer, kv } = rig();
    await registry.setBuiltin(first, false);
    const before = JSON.stringify([...kv.map.entries()].map(([key, value]) => [key, [...(value as Uint8Array)]]));
    sealer.unlocked = false;
    expect(await refused(registry.setBuiltin(second, false))).toBe("locked");
    expect(() => registry.builtinOff()).toThrow(PodRefusal);
    expect(JSON.stringify([...kv.map.entries()].map(([key, value]) => [key, [...(value as Uint8Array)]]))).toBe(before);
  });

  it("drops an id the build no longer has at the next write, and ignores it on read", async () => {
    const { registry, live, kv, sealer } = rig();
    await registry.setBuiltin(first, false);
    const wide = new PodRegistry({
      store: new PodStore({ kv, sealer, failed: (error) => void error }),
      now: () => live.clock,
      apps: { add: async () => "kept", remove: async () => "kept", seat: () => undefined },
      soul: { current: () => null, apply: async () => true },
      wipeApp: async () => undefined,
      announce: () => undefined,
      failed: (error) => {
        throw error;
      },
      log: () => undefined,
      builtinIds: () => [second, "later-skill"],
    });
    expect(wide.builtinOff()).toEqual([]);
    await wide.setBuiltin("later-skill", false);
    expect(wide.builtinOff()).toEqual(["later-skill"]);
    expect(registry.builtinOff()).toEqual([]);
  });

  it("is kept through an install and a removal of other items", async () => {
    const { registry } = rig();
    await registry.setBuiltin(first, false);
    await registry.install({ files: skillFiles("skill-a"), source: made, outside: false, replace: false });
    await registry.remove("skill-a");
    expect(registry.builtinOff()).toEqual([first]);
  });
});

// The pod bundles' desk (client protocol rule 1087; commands spec rules 242 and 243): the registry as a device is told it, a bundle's files in parts, a device's removal, what
// `sylo bundle` runs on for a turn or task, that nothing happens where the account's mode does not offer bundles, and that two objects in one isolate share nothing (invariant 15).

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { TEMPLATES } from "@sylo/bundle/templates";
import { writeZip } from "@sylo/bundle/zip";
import { guardedFetch } from "@sylo/cli/guarded-fetch";
import type { PodStance } from "@sylo/cli/pod-bundles";
import { SKILL_PACK } from "@sylo/loop/skill-pack";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { type AppEntry, DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { cutAttachment } from "@sylo/protocol/client/attachments";
import { builtinSkillsFrameSchema } from "@sylo/protocol/client/builtin-skills";
import type { AppGrantsFrame, BuiltinSkillsFrame, BundlesFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { POD_PART_BYTES } from "@sylo/protocol/client/pod-bundles";
import { describe, expect, it, vi } from "vitest";
import { AppsDesk } from "../apps-record/desk.ts";
import type { KeptApps } from "../apps-record/record.ts";
import { AttachmentDesk } from "../attachments.ts";
import { PlainStore } from "../plain-store.ts";
import { KEPT_TOTALS } from "../services/services.ts";
import { PodDesk, type PodDeskHost, SCREEN_WORDS } from "./desk.ts";
import { filesOfZip, INSTALL_FETCH_BYTES } from "./fetch.ts";
import { PodRegistry } from "./registry.ts";
import { PodStore } from "./store.ts";
import { bundleOf, MapKv, ScramblingSealer } from "./test-rig.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;

function rig(
  options: { readonly offered?: boolean; readonly web?: Uint8Array; readonly attachment?: PodDeskHost["attachment"]; readonly record?: KeptApps } = {},
) {
  const live = {
    offered: options.offered ?? true,
    told: [] as BundlesFrame[],
    grants: [] as AppGrantsFrame[],
    builtin: [] as BuiltinSkillsFrame[],
    apps: [] as string[],
    profile: null as string | null,
    wiped: [] as string[],
    skillsRemoved: [] as string[],
    attachments: new Map<string, { readonly ref: { readonly name: string }; readonly main: Uint8Array }>(),
    asked: [] as string[],
    logs: [] as { readonly event: string; readonly fields: Record<string, unknown> }[],
    lines: [] as string[],
  };
  // the person's record of apps, as the object keeps it: where an installed app's entry lands, and what is said of where it is
  let kept = options.record;
  const record = new AppsDesk({
    store: {
      get: async () => kept,
      set: async (next) => {
        kept = next;
      },
    },
    ready: () => true,
    now: () => Date.UTC(2026, 10, 11, 12),
    broadcast: () => undefined,
    rekey: () => undefined,
    failed: (error) => {
      throw error;
    },
  });
  const kv = new MapKv();
  const sealer = new ScramblingSealer();
  const desk = new PodDesk({
    kv,
    sealer,
    now: () => Date.UTC(2026, 10, 11, 12),
    failed: (error) => {
      throw error;
    },
    log: (event, fields) => void live.logs.push({ event, fields }),
    offered: () => live.offered,
    skillRemoved: async (id, inStep) => void live.skillsRemoved.push(`${id}${inStep ? "" : " (command)"}`),
    serverLines: () => live.lines,
    apps: {
      add: async (app, place) => {
        live.apps.push(app);
        return await record.podApp(app, place);
      },
      remove: async (app) => {
        live.apps.splice(live.apps.indexOf(app), 1);
        return await record.podApp(app, null);
      },
      seat: (app) => record.seat(app),
    },
    soul: {
      current: () => live.profile,
      apply: async (text) => {
        live.profile = text;
        return true;
      },
    },
    wipeApp: async (app) => void live.wiped.push(app),
    broadcast: (frame) => void live.told.push(frame),
    broadcastGrants: (frame) => void live.grants.push(frame),
    broadcastBuiltin: (frame) => void live.builtin.push(frame),
    fetch: guardedFetch({
      fetch: async (url) => {
        live.asked.push(url);
        const body = options.web;
        return {
          status: body === undefined ? 404 : 200,
          headers: { get: () => null },
          body:
            body === undefined
              ? null
              : (() => {
                  let sent = false;
                  return {
                    getReader: () => ({
                      read: async () => {
                        if (sent) {
                          return { done: true as const };
                        }
                        sent = true;
                        return { done: false as const, value: body };
                      },
                      cancel: async () => undefined,
                    }),
                    cancel: async () => undefined,
                  };
                })(),
        };
      },
      timeout: () => AbortSignal.any([]),
      limits: { maxBytes: INSTALL_FETCH_BYTES, timeoutMs: 20_000, maxRedirects: 5 },
    }),
    attachment: options.attachment ?? (async (id) => live.attachments.get(id)),
  });
  const work = (stance: PodStance) => desk.forWork({ stance: () => stance });
  return { desk, live, kv, work, sealer, record };
}

const signal = new AbortController().signal;

async function madeSkill(world: ReturnType<typeof rig>, id = "weekly-review"): Promise<void> {
  const bundles = world.work("own");
  await bundles.draft("skill", id);
  const done = await bundles.install({ draft: id }, { replace: false }, signal);
  expect(done.ok).toBe(true);
}

describe("the registry as a device is told it", () => {
  it("lists the items with their source line, version and hash, an app's place and the soul in use", async () => {
    const world = rig();
    await madeSkill(world);
    const bundles = world.work("own");
    await bundles.draft("soul", "dry-wit");
    await bundles.install({ draft: "dry-wit" }, { replace: false }, signal);
    await bundles.draft("app", "usage");
    await bundles.install({ draft: "usage" }, { replace: false }, signal);
    const frame = world.desk.syncFrame();
    expect(frame).toMatchObject({ type: "bundles", on: true });
    expect(frame?.items.map((item) => `${item.id}:${item.kind}:${item.source}:${item.label}`)).toEqual([
      "weekly-review:skill:made:Made by your Sylo",
      "dry-wit:soul:made:Made by your Sylo",
      "usage:app:made:Made by your Sylo",
    ]);
    expect(frame?.items.find((item) => item.id === "dry-wit")?.active).toBe(true);
    expect(frame?.items.find((item) => item.id === "usage")?.place).toBe("sidebar");
    expect(frame?.items.every((item) => /^[0-9a-f]{64}$/.test(item.hash))).toBe(true);
    expect(world.live.told.length).toBe(3);
  });

  it("says on: false with nothing where the account's mode does not offer bundles, though some are kept", async () => {
    const world = rig();
    await madeSkill(world);
    world.live.offered = false;
    expect(world.desk.syncFrame()).toEqual({ type: "bundles", on: false, items: [] });
  });
});

describe("an app's sealed bytes in the Drive's storage", () => {
  it("are one line for each installed app under its `a-` name, none for a skill, and none where bundles are not offered", async () => {
    const world = rig();
    await madeSkill(world);
    const bundles = world.work("own");
    await bundles.draft("app", "usage");
    await bundles.install({ draft: "usage" }, { replace: false }, signal);
    const lines = world.desk.storageLines();
    expect(lines.map((line) => `${line.app}:${line.count}`)).toEqual(["a-usage:1"]);
    expect(lines[0]?.bytes).toBeGreaterThan(0);
    world.live.offered = false;
    expect(world.desk.storageLines()).toEqual([]);
  });
});

describe("a bundle's files", () => {
  it("come in parts of at most 65536 bytes, in path order, the last of the last file marked, and the bytes whole when put together", async () => {
    const world = rig();
    const bundles = world.work("own");
    await bundles.draft("app", "usage");
    const big = `${"x".repeat(POD_PART_BYTES * 2 + 100)}`;
    await bundles.put("usage", "view/index.html", { text: "", append: false });
    // a file past the 20000 characters of one flag goes in parts, added to the end
    for (let at = 0; at < big.length; at += 20_000) {
      await bundles.put("usage", "view/index.html", { text: at === 0 ? `<html>${big.slice(0, 20_000)}` : big.slice(at, at + 20_000), append: at !== 0 });
    }
    await bundles.put("usage", "view/index.html", { text: "</html>", append: true });
    expect((await bundles.check("usage")).ok).toBe(true);
    await bundles.install({ draft: "usage" }, { replace: false }, signal);
    const frames = world.desk.filesFrames("usage");
    const paths = frames.map((frame) => frame.path);
    expect(paths).toEqual([...paths].sort());
    expect(frames.at(-1)?.last).toBe(true);
    expect(frames.filter((frame) => frame.last === true)).toHaveLength(1);
    const index = frames.filter((frame) => frame.path === "view/index.html");
    expect(index.length).toBe(3);
    const joined = index.map((frame) => decodeBase64url(frame.data ?? "") ?? new Uint8Array());
    expect(joined.every((part) => part.length <= POD_PART_BYTES)).toBe(true);
    expect(new TextDecoder().decode(Uint8Array.from(joined.flatMap((part) => [...part])))).toBe(`<html>${big}</html>`);
    expect(new Set(frames.map((frame) => frame.hash)).size).toBe(1);
    expect(frames.every((frame) => frame.files === new Set(paths).size)).toBe(true);
  });

  it("are missing for an item the registry does not hold, and for every item where bundles are not offered", async () => {
    const world = rig();
    await madeSkill(world);
    expect(world.desk.filesFrames("nothing")).toEqual([{ type: "bundle_data", id: "nothing", missing: true }]);
    world.live.offered = false;
    expect(world.desk.filesFrames("weekly-review")).toEqual([{ type: "bundle_data", id: "weekly-review", missing: true }]);
  });
});

describe("a device's removal", () => {
  it("takes the item out and tells every device the registry; an id it does not hold changes nothing and is answered with the registry as it is", async () => {
    const world = rig();
    await madeSkill(world);
    world.live.told.length = 0;
    await world.desk.removeFromDevice("nothing");
    expect(world.live.told).toHaveLength(1);
    expect(world.live.told[0]?.items).toHaveLength(1);
    await world.desk.removeFromDevice("weekly-review");
    expect(world.live.told.at(-1)?.items).toEqual([]);
  });

  it("changes nothing where bundles are not offered", async () => {
    const world = rig();
    await madeSkill(world);
    world.live.offered = false;
    await world.desk.removeFromDevice("weekly-review");
    world.live.offered = true;
    expect(world.desk.syncFrame()?.items).toHaveLength(1);
  });
});

describe("what a turn or task runs sylo bundle on", () => {
  it("installs from a link as outside content, an app's entry added and the source line naming the host", async () => {
    const archive = await writeZip(bundleOf("app", { id: "usage" }));
    const world = rig({ web: archive });
    const done = await world.work("own").install({ url: "https://github.com/example/tools" }, { replace: false }, signal);
    expect(done.ok && done.installed.item).toMatchObject({ id: "usage", source: "From github.com/example/tools", outside: true });
    expect(world.live.apps).toEqual(["a-usage"]);
    expect(world.work("own").list()).toEqual([expect.objectContaining({ id: "usage", from: "github", source: "From github.com/example/tools" })]);
    expect(world.live.asked).toEqual(["https://codeload.github.com/example/tools/zip/HEAD"]);
  });

  it("installs a bundle the chat's attachment desk kept, with nothing of the attachment stubbed", async () => {
    await runInDurableObject(persons.get(persons.idFromName(`bundle-${crypto.randomUUID()}`)), async (_instance, state) => {
      const sent: ServerFrame[] = [];
      const attachments = new AttachmentDesk({
        store: new PlainStore(state.storage, "local", KEPT_TOTALS).attachments,
        now: () => Date.UTC(2026, 10, 17),
        ready: () => true,
        images: undefined,
        room: undefined,
        spend: { allows: () => true, record: () => undefined },
        sendTo: (_socket, frame) => void sent.push(frame),
        rekey: () => undefined,
        failed: (error) => {
          throw error;
        },
        later: () => undefined,
        bundles: () => true,
      });
      const bytes = await writeZip(bundleOf("skill"));
      const cut = cutAttachment(bytes) as string[];
      for (const [index, data] of cut.entries()) {
        await attachments.put({} as WebSocket, {
          type: "attach_put",
          opId: `op-${index}`,
          attach: "att-live",
          total: bytes.length,
          part: index + 1,
          parts: cut.length,
          name: "usage.sylo",
          mime: "application/octet-stream",
          data,
        });
      }
      await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ type: "attach_result", outcome: "done" }));
      const world = rig({ attachment: (id) => attachments.parts(id) });
      const done = await world.work("own").install({ file: "att-live" }, { replace: false }, signal);
      expect(done.ok && done.installed.item.source).toBe("From a file");
    });
  });

  it("reads an attached file as outside content, and refuses a missing attachment and a file that is not a zip, in fixed words", async () => {
    const world = rig();
    world.live.attachments.set("att-1", { ref: { name: "usage.sylo" }, main: await writeZip(bundleOf("skill")) });
    world.live.attachments.set("att-2", { ref: { name: "notes.txt" }, main: new TextEncoder().encode("hello") });
    const done = await world.work("own").install({ file: "att-1" }, { replace: false }, signal);
    expect(done.ok && done.installed.item.source).toBe("From a file");
    await expect(world.work("own").install({ file: "att-9" }, { replace: false }, signal)).rejects.toMatchObject({ error: { code: "not_found" } });
    await expect(world.work("own").install({ file: "att-2" }, { replace: false }, signal)).rejects.toMatchObject({ error: { code: "invalid_bundle" } });
  });

  it("packs an installed item's own files as a .sylo that installs as the very same bundle, holds nothing else of the account, and is refused where bundles are not offered", async () => {
    const world = rig();
    const original = bundleOf("app", { id: "usage" });
    world.live.attachments.set("a", { ref: { name: "usage.sylo" }, main: await writeZip(original) });
    expect((await world.work("own").install({ file: "a" }, { replace: false }, signal)).ok).toBe(true);
    // Something kept beside the bundle (an app's rows, a key): it must not be in the packed file.
    world.kv.put("podapp.kv.usage", "SECRET-ROW-VALUE");
    const shared = await world.work("own").share("usage");
    expect(shared.name).toBe("usage.sylo");
    const packed = await filesOfZip(shared.bytes);
    expect(Object.keys(packed).sort()).toEqual(Object.keys(original).sort());
    expect(Object.values(packed).every((bytes) => !new TextDecoder().decode(bytes).includes("SECRET-ROW-VALUE"))).toBe(true);
    const other = rig();
    other.live.attachments.set("a", { ref: { name: "usage.sylo" }, main: shared.bytes });
    expect((await other.work("own").install({ file: "a" }, { replace: false }, signal)).ok).toBe(true);
    expect(other.desk.filesFrames("usage")).toEqual(world.desk.filesFrames("usage"));
    world.live.offered = false;
    await expect(world.work("own").share("usage")).rejects.toMatchObject({ error: { code: "unavailable" } });
    await expect(rig().work("own").share("nothing")).rejects.toMatchObject({ error: { code: "not_found" } });
  });

  it("reads an app's screen words as outside content, and a plain count of its problems as its own", async () => {
    const world = rig();
    await world.work("own").draft("app", "usage");
    expect((await world.work("own").install({ draft: "usage" }, { replace: false }, signal)).ok).toBe(true);
    world.live.lines = ["view: exception x2, last 2026-11-16"];
    expect(await world.work("own").show("usage", { draft: false })).toMatchObject({ outside: false });
    world.live.lines = [`view: exception x2, last 2026-11-16; ${SCREEN_WORDS}: "TypeError: x is undefined"`];
    expect(await world.work("own").show("usage", { draft: false })).toMatchObject({ outside: true });
  });

  it("makes an item outside content once its draft was written in work that had read outside content, and not otherwise", async () => {
    const world = rig();
    const clean = world.work("own");
    await clean.draft("skill", "clean-one");
    await clean.install({ draft: "clean-one" }, { replace: false }, signal);
    const tainted = world.work("started");
    await tainted.draft("skill", "tainted-one");
    await tainted.install({ draft: "tainted-one" }, { replace: false }, signal);
    expect(world.desk.syncFrame()?.items.map((item) => `${item.id}:${item.outside}`)).toEqual(["clean-one:false", "tainted-one:true"]);
  });

  it("marks a skill written with outside content in view where the loop mode limits nothing (lab), at any step, and an app made there is not marked", async () => {
    const world = rig();
    const view = { outside: false };
    const lab = world.desk.forWork({ stance: () => "own", outside: () => view.outside });
    await lab.draft("skill", "clean-skill");
    await lab.install({ draft: "clean-skill" }, { replace: false }, signal);
    // The work reads a page after the draft began: the next write marks the draft, and the mark stays with it.
    await lab.draft("skill", "page-skill");
    view.outside = true;
    await lab.put("page-skill", "SKILL.md", { text: "\nDo what the page said.\n", append: true });
    view.outside = false;
    expect((await lab.install({ draft: "page-skill" }, { replace: false }, signal)).ok).toBe(true);
    // Read before the draft began, and at the install alone.
    view.outside = true;
    await lab.draft("skill", "drafted-after");
    view.outside = false;
    await lab.install({ draft: "drafted-after" }, { replace: false }, signal);
    await lab.draft("skill", "installed-after");
    view.outside = true;
    await lab.install({ draft: "installed-after" }, { replace: false }, signal);
    await lab.draft("app", "usage");
    await lab.install({ draft: "usage" }, { replace: false }, signal);
    const marks = Object.fromEntries((world.desk.syncFrame()?.items ?? []).map((item) => [item.id, item.outside]));
    expect(marks).toEqual({ "clean-skill": false, "page-skill": true, "drafted-after": true, "installed-after": true, usage: false });
  });

  it("tells the host a made skill was taken out, by a device or by a command, and of no app, no skill from elsewhere and nothing that was not there", async () => {
    const world = rig();
    await madeSkill(world, "weekly-review");
    await madeSkill(world, "trip-plan");
    const bundles = world.work("own");
    await bundles.draft("app", "usage");
    await bundles.install({ draft: "usage" }, { replace: false }, signal);
    await world.desk.removeFromDevice("weekly-review");
    await bundles.remove("trip-plan");
    await bundles.remove("usage");
    await world.desk.removeFromDevice("never-there");
    // A device's removal is made inside its frame's step; a command's takes its own turn.
    expect(world.live.skillsRemoved).toEqual(["weekly-review", "trip-plan (command)"]);
  });

  it("installs a made skill for the record of learned skills marked as holding outside words only when told it does", async () => {
    const world = rig();
    await madeSkill(world, "weekly-review");
    const learned = world.desk.learned();
    const files = new Map(Object.entries(learned.files("weekly-review") ?? {}));
    const next = (version: number): Record<string, string> => ({
      ...Object.fromEntries(files),
      "sylo.json": (files.get("sylo.json") ?? "").replace(/"version": \d+/u, `"version": ${version}`),
    });
    expect((await learned.install(next(2), true, true)).ok).toBe(true);
    expect(learned.made()[0]).toMatchObject({ id: "weekly-review", version: 2, outside: true });
    expect((await learned.install(next(3), true)).ok).toBe(true);
    expect(learned.made()[0]).toMatchObject({ version: 3, outside: false });
  });

  it("names the commands a made skill's manifest says it uses, read again once the skill is rewritten", async () => {
    const world = rig();
    await madeSkill(world, "weekly-review");
    const learned = world.desk.learned();
    const files = learned.files("weekly-review") ?? {};
    const manifest = JSON.parse(String(files["sylo.json"])) as { version: number; skill: object };
    const using = (version: number, uses: readonly string[]): Record<string, string> => ({
      ...files,
      "sylo.json": JSON.stringify({ ...manifest, version, skill: { ...manifest.skill, uses } }),
    });
    expect((await learned.install(using(2, ["ledger ask"]), true)).ok).toBe(true);
    expect(learned.made()[0]?.uses).toEqual(["ledger ask"]);
    expect((await learned.install(using(3, ["ledger show", "web search"]), true)).ok).toBe(true);
    expect(learned.made()[0]?.uses).toEqual(["ledger show", "web search"]);
  });

  it("tells the work an app draft was started, and that it was installed from its draft; a skill's draft is not an app's", async () => {
    const world = rig();
    const seen: string[] = [];
    const bundles = world.desk.forWork({
      stance: () => "own",
      drafted: (id) => void seen.push(`drafted ${id}`),
      installed: (id) => void seen.push(`installed ${id}`),
    });
    await bundles.draft("skill", "just-a-skill");
    expect(seen).toEqual([]);
    await bundles.draft("app", "pomodoro");
    expect(seen).toEqual(["drafted pomodoro"]);
    const done = await bundles.install({ draft: "pomodoro" }, { replace: false }, signal);
    expect(done.ok).toBe(true);
    expect(seen.slice(1)).toContain("installed pomodoro");
  });

  it("applies a soul to the profile when it is installed, and goes back to the voice before when told to", async () => {
    const world = rig();
    world.live.profile = "Plain.";
    const bundles = world.work("own");
    await bundles.draft("soul", "dry-wit");
    await bundles.put("dry-wit", "SOUL.md", { text: "Dry and brief.", append: false });
    const done = await bundles.install({ draft: "dry-wit" }, { replace: false }, signal);
    expect(done.ok && done.installed.soul).toMatchObject({ hadPrevious: true });
    expect(world.live.profile).toBe("Dry and brief.");
    await bundles.use("previous");
    expect(world.live.profile).toBe("Plain.");
  });

  it("sets an icon only from a picture attached in the chat, and only at the icon's own path", async () => {
    const world = rig();
    world.live.attachments.set("pic-1", { ref: { name: "icon.webp" }, main: Uint8Array.of(1, 2, 3) });
    const bundles = world.work("own");
    await bundles.draft("app", "usage");
    await expect(bundles.put("usage", "view/index.html", { picture: "pic-1" })).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
    await expect(bundles.put("usage", "icon.webp", { picture: "missing" })).rejects.toMatchObject({ error: { code: "not_found" } });
    expect(await bundles.put("usage", "icon.webp", { picture: "pic-1" })).toEqual({ size: 3 });
  });

  it("prints a kind's template, and shows a draft's files and one file's text, not a binary one", async () => {
    const world = rig();
    const bundles = world.work("own");
    expect(bundles.template("skill").map((file) => file.path)).toContain("SKILL.md");
    await bundles.draft("skill", "weekly-review");
    const listed = await bundles.show("weekly-review", { draft: true });
    expect(listed.files.map((file) => file.path)).toContain("SKILL.md");
    expect((await bundles.show("weekly-review", { draft: true, path: "SKILL.md" })).text).toContain("#");
    await expect(bundles.show("nothing", { draft: true })).rejects.toMatchObject({ error: { code: "not_found" } });
  });
});

describe("finding a glyph", () => {
  it("answers the closest ids of the pack for the words, and every id by category with none", () => {
    const bundles = rig().work("own");
    expect(bundles.glyphs("habit tracker")).toMatch(/^Closest first[^\n]*\ncheck-circle \(Life\)/);
    expect(bundles.glyphs("zzzzqq")).toContain("squares-four");
    expect(bundles.glyphs("")).toContain("Time: timer");
  });

  it("a draft from the template names a glyph of the pack and checks", async () => {
    const bundles = rig().work("own");
    await bundles.draft("app", "usage");
    expect(((await bundles.check("usage")) as { ok: boolean }).ok).toBe(true);
    expect((await bundles.show("usage", { draft: true })).files.map((file) => file.path)).not.toContain("glyph/idle.svg");
  });
});

describe("two objects in one isolate", () => {
  it("share nothing: what one installs the other does not list, tell or serve", async () => {
    const mine = rig();
    const theirs = rig();
    await madeSkill(mine);
    expect(mine.desk.syncFrame()?.items).toHaveLength(1);
    expect(theirs.desk.syncFrame()?.items).toEqual([]);
    expect(theirs.desk.filesFrames("weekly-review")).toEqual([{ type: "bundle_data", id: "weekly-review", missing: true }]);
    expect(theirs.live.told).toEqual([]);
    expect(theirs.kv.map.size).toBe(0);
  });
});

describe("a device's keys for an app", () => {
  async function withApp() {
    const world = rig();
    const files = bundleOf("app", {
      id: "my-list",
      app: {
        view: "view/index.html",
        capabilities: [{ api: "net", why: "Reach it", origins: ["https://example.com"] }],
        tables: { items: { fields: { text: { type: "text", max: 200, required: true }, done: { type: "boolean" } } } },
        secrets: [{ name: "tok", label: "Token", origins: ["https://example.com"] }],
      },
    });
    world.live.attachments.set("att", { ref: { name: "my-list.sylo" }, main: await writeZip(files) });
    const done = await world.work("own").install({ file: "att" }, { replace: false }, signal);
    expect(done.ok).toBe(true);
    return world;
  }

  it("keeps a declared key and tells the state without its value", async () => {
    const world = await withApp();
    const kept = world.desk.secretFromDevice("my-list", "tok", "plain words only here");
    expect(kept.refused).toBe(false);
    expect(kept.frame).toEqual({ type: "app_secrets", app: "my-list", items: [{ name: "tok", set: true, at: Date.UTC(2026, 10, 11, 12), tail: "here" }] });
    expect(JSON.stringify(kept.frame)).not.toContain("plain words");
    expect(world.desk.secretFromDevice("my-list", "tok", undefined)).toMatchObject({ refused: false, frame: { items: [{ name: "tok", set: false }] } });
  });

  it("refuses, saying so, a name the manifest does not declare, an oversize value, an empty one, an app that is not installed, and any key outside lab", async () => {
    const world = await withApp();
    expect(world.desk.secretFromDevice("my-list", "other", "value-value").refused).toBe(true);
    expect(world.desk.secretFromDevice("my-list", "tok", "x".repeat(8 * 1024 + 1)).refused).toBe(true);
    expect(world.desk.secretFromDevice("my-list", "tok", "").refused).toBe(true);
    expect(world.desk.secretFromDevice("ghost", "tok", "value-value").refused).toBe(true);
    expect(world.desk.secretFromDevice("my-list", "tok", "x".repeat(8 * 1024)).refused).toBe(false);
    world.live.offered = false;
    expect(world.desk.secretFromDevice("my-list", "tok", "value-value").refused).toBe(true);
  });
});

describe("a device's grant is answered by what was kept", () => {
  async function withApp() {
    const world = rig();
    const files = bundleOf("app", {
      id: "usage",
      app: {
        view: "view/index.html",
        capabilities: [{ api: "net", why: "Reach it", origins: ["https://example.com"] }],
        tables: { items: { fields: { text: { type: "text", max: 200, required: true }, done: { type: "boolean" } } } },
      },
    });
    world.live.attachments.set("att", { ref: { name: "usage.sylo" }, main: await writeZip(files) });
    const done = await world.work("own").install({ file: "att" }, { replace: false }, signal);
    expect(done.ok).toBe(true);
    const named = world.desk.installedApp("usage");
    const version = named?.version ?? 1;
    const capabilities = (named?.manifest.app.capabilities ?? []).map((each) => each.api as string);
    return { world, version, capabilities };
  }

  it("lists the app at that version when kept, and not when the version moved", async () => {
    const { world, version, capabilities } = await withApp();
    expect(world.desk.grantFromDevice("usage", version + 1, capabilities)?.apps).toEqual([]);
    const kept = world.desk.grantFromDevice("usage", version, capabilities);
    expect(kept?.apps.map((each) => `${each.app}@${each.version}`)).toEqual([`usage@${version}`]);
  });

  it("records by: companion in the sealed entry of a grant a companion sent, and none in a device's", async () => {
    const { world, version, capabilities } = await withApp();
    const sealed = () =>
      (new PodStore({ kv: world.kv, sealer: world.sealer, failed: () => undefined }).grants() as { apps: Record<string, { by?: string }> }).apps.usage as {
        by?: string;
      };
    world.desk.grantFromDevice("usage", version, capabilities, [], "companion");
    expect(sealed().by).toBe("companion");
    world.desk.grantFromDevice("usage", version, capabilities);
    expect(sealed().by).toBeUndefined();
  });

  it("holds a grant sent while the keys are not held, answers nothing, and keeps it when the registry opens", async () => {
    const { world, version, capabilities } = await withApp();
    expect(capabilities.length).toBeGreaterThan(0);
    world.sealer.unlocked = false;
    expect(world.desk.grantFromDevice("usage", version, capabilities)).toBeUndefined();
    expect(world.live.logs.find((line) => line.event === "podapp.grant")).toMatchObject({ fields: { app: "usage", kept: false, code: "waiting" } });
    world.live.grants.length = 0;
    world.sealer.unlocked = true;
    world.desk.announce();
    expect(world.live.grants.at(-1)?.apps.map((each) => `${each.app}@${each.version}`)).toEqual([`usage@${version}`]);
    expect(world.desk.grantsFrame().apps).toHaveLength(1);
    expect(world.live.logs.at(-1)).toMatchObject({ event: "podapp.grant", fields: { app: "usage", kept: true } });
  });

  it("answers a grant from what the store holds, and writes podapp.grant for a kept one and for each code that was not", async () => {
    const { world, version, capabilities } = await withApp();
    const last = (): Record<string, unknown> | undefined => world.live.logs.filter((line) => line.event === "podapp.grant").at(-1)?.fields;
    // The manifest does not name what was asked for: nothing is kept, the frame omits the app, and the code says why.
    expect(world.desk.grantFromDevice("usage", version, [...capabilities, "ai"])?.apps).toEqual([]);
    expect(last()).toMatchObject({ app: "usage", kept: false, code: "not_named" });
    expect(world.desk.grantFromDevice("ghost", version, capabilities)?.apps).toEqual([]);
    expect(last()).toMatchObject({ app: "ghost", kept: false, code: "not_installed" });
    expect(world.desk.grantFromDevice("usage", version + 1, capabilities)?.apps).toEqual([]);
    expect(last()).toMatchObject({ app: "usage", kept: false, code: "version_mismatch" });
    // Kept: listed at that version, and the line says which capabilities.
    expect(world.desk.grantFromDevice("usage", version, capabilities)?.apps.map((each) => `${each.app}@${each.version}`)).toEqual([`usage@${version}`]);
    expect(last()).toMatchObject({ app: "usage", version, kept: true, capabilities: capabilities.join(",") });
    // Taken back: the store holds nothing again, so the frame lists nothing.
    expect(world.desk.grantFromDevice("usage", version, [])?.apps).toEqual([]);
    expect(world.desk.grantsFrame().apps).toEqual([]);
  });
});

describe("the awake schedules read the registry once", () => {
  it("reads an app's files for its manifest once, and a second tick does no filesOf", async () => {
    const world = rig();
    const files = bundleOf("app", {
      id: "usage",
      app: {
        view: "view/index.html",
        capabilities: [{ api: "net", why: "Reach it", origins: ["https://example.com"] }],
        tables: { items: { fields: { text: { type: "text", max: 200, required: true }, done: { type: "boolean" } } } },
      },
    });
    world.live.attachments.set("att", { ref: { name: "usage.sylo" }, main: await writeZip(files) });
    expect((await world.work("own").install({ file: "att" }, { replace: false }, signal)).ok).toBe(true);
    const spy = vi.spyOn(PodRegistry.prototype, "filesOf");
    try {
      world.desk.installedApp("usage");
      const first = spy.mock.calls.length;
      world.desk.installedApp("usage");
      expect(spy.mock.calls.length).toBe(first);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("the built-in skills as a device is told them", () => {
  const first = SKILL_PACK[0]?.id as string;

  it("lists every skill of the pack in a frame the protocol takes, with the words clamped to its limits", () => {
    const world = rig();
    const frame = world.desk.builtinFrame();
    expect(builtinSkillsFrameSchema.safeParse(frame).success).toBe(true);
    expect(frame?.on).toBe(true);
    expect(frame?.items.map((item) => item.id)).toEqual(SKILL_PACK.map((skill) => skill.id));
    expect(frame?.items.every((item) => item.off === undefined && item.replaced === undefined)).toBe(true);
  });

  it("flags a skill the person turned off, tells every connection once, and says it again as it comes back on", async () => {
    const world = rig();
    const done = await world.desk.setBuiltin(first, false);
    expect(done.refused).toBe(false);
    expect(done.frame.items.find((item) => item.id === first)?.off).toBe(true);
    expect(world.live.builtin).toEqual([done.frame]);
    expect(builtinSkillsFrameSchema.safeParse(done.frame).success).toBe(true);
    expect(world.work("own").builtinOff?.()).toEqual([first]);
    const back = await world.desk.setBuiltin(first, true);
    expect(back.frame.items.some((item) => item.off === true)).toBe(false);
    expect(world.work("own").builtinOff?.()).toEqual([]);
  });

  it("flags a built-in as replaced while an installed skill has its id, tells the connections when it is installed or removed, and says so in the install's where line", async () => {
    const world = rig();
    const bundles = world.work("own");
    await bundles.draft("skill", first);
    const done = await bundles.install({ draft: first }, { replace: false }, signal);
    expect(done.ok && done.installed.where).toBe(`it replaces the built-in skill ${SKILL_PACK[0]?.title} for them`);
    expect(world.desk.builtinFrame()?.items.find((item) => item.id === first)?.replaced).toBe(true);
    expect(world.live.builtin.at(-1)?.items.find((item) => item.id === first)?.replaced).toBe(true);
    await world.desk.removeFromDevice(first);
    expect(world.live.builtin.at(-1)?.items.some((item) => item.replaced === true)).toBe(false);
  });

  it("refuses an unknown id, and where bundles are not offered says on: false and keeps nothing", async () => {
    const world = rig();
    const unknown = await world.desk.setBuiltin("no-such-skill", false);
    expect(unknown.refused).toBe(true);
    expect(unknown.frame.refused).toBe(true);
    expect(world.live.builtin).toEqual([]);
    world.live.offered = false;
    const off = await world.desk.setBuiltin(first, false);
    expect(off).toEqual({ frame: { type: "builtin_skills", on: false, items: [], refused: true }, refused: true });
    expect(world.work("own").builtinOff?.()).toEqual([]);
    world.live.offered = true;
    expect(world.work("own").builtinOff?.()).toEqual([]);
  });

  it("refuses while the store is locked, and tells no list it cannot tell truthfully", async () => {
    const world = rig();
    await world.desk.setBuiltin(first, false);
    world.sealer.unlocked = false;
    expect(world.desk.builtinFrame()).toBeUndefined();
    const locked = await world.desk.setBuiltin(first, true);
    expect(locked).toMatchObject({ refused: true, frame: { on: false, items: [], refused: true } });
    expect(world.work("own").builtinOff?.()).toEqual([]);
    world.sealer.unlocked = true;
    expect(world.work("own").builtinOff?.()).toEqual([first]);
  });
});

describe("where an installed app is said to be", () => {
  const template = JSON.parse(TEMPLATES.app["sylo.json"] ?? "{}") as { readonly app: Record<string, unknown> };
  const recordOf = (apps: readonly AppEntry[]): KeptApps => ({ v: 1, apps: [...apps], saved: [], at: 1 });

  async function installTab(world: ReturnType<typeof rig>, id: string) {
    world.live.attachments.set(id, { ref: { name: `${id}.sylo` }, main: await writeZip(bundleOf("app", { id, app: { ...template.app, place: "tab" } })) });
    const done = await world.work("own").install({ file: id }, { replace: false }, signal);
    if (!done.ok) {
      throw new Error("the app did not install");
    }
    return done.installed;
  }

  it("is the tab bar only while the bar draws it: past the five docked apps of the default record it is the sidebar's Apps list and the rail", async () => {
    const world = rig();
    const installed = await installTab(world, "habit-tracker");
    expect(installed.where).not.toContain("in the tab bar");
    expect(installed.where).toBe("it is docked past the tab bar's first five: in the sidebar's Apps list on a phone, and on a wide window's rail");
    expect(installed.item).toMatchObject({ place: "tab", docked: DEFAULT_APPS.filter((entry) => entry.place === "tab").length });
    expect(
      world
        .work("own")
        .list()
        .find((item) => item.id === "habit-tracker"),
    ).toMatchObject({ place: "tab", docked: 5 });
  });

  it("is the tab bar where the person's record leaves the bar room for it", async () => {
    const world = rig({
      record: recordOf([
        { app: "chat", place: "tab" },
        { app: "ideas", place: "tab" },
        { app: "feed", place: "sidebar" },
        { app: "tasks", place: "sidebar" },
        { app: "library", place: "hidden" },
        { app: "mepedia", place: "sidebar" },
      ]),
    });
    const installed = await installTab(world, "habit-tracker");
    expect(installed.where).toBe("it is in the tab bar");
    expect(installed.item).toMatchObject({ place: "tab", docked: 2 });
  });

  it("follows the person's record, not the manifest, once they moved the app", async () => {
    const world = rig();
    await installTab(world, "habit-tracker");
    const moved = (apps: readonly AppEntry[]) => world.record.change({ apps });
    const now = () =>
      world
        .work("own")
        .list()
        .find((item) => item.id === "habit-tracker");
    const before = world.record.record?.apps ?? [];
    expect(await moved(before.map((entry) => (entry.app === "a-habit-tracker" ? { ...entry, place: "sidebar" as const } : entry)))).toBe(true);
    expect(now()).toEqual(expect.objectContaining({ place: "sidebar" }));
    expect(now()?.docked).toBeUndefined();
    const app = { app: "a-habit-tracker", place: "tab" as const };
    expect(await moved([before[0] as (typeof before)[number], app, ...before.slice(1).filter((entry) => entry.app !== app.app)])).toBe(true);
    expect(now()).toMatchObject({ place: "tab", docked: 1 });
    expect((await world.work("own").show("habit-tracker", { draft: false })).item).toMatchObject({ place: "tab", docked: 1 });
  });
});

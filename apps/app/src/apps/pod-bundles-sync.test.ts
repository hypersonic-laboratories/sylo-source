/**
 * The `bundles` frame fills the pod app registry: apps get their record id (`a-<id>`), skills and souls go to their own list, a removal is sent as `bundle_remove` by
 * the registry's id, and an account the edge says has no bundles is offered none.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../release", async (importOriginal) => {
  const real = await importOriginal<typeof import("../release")>();
  return { ...real, RELEASE: { ...real.RELEASE, podBundles: true } };
});

import type { BuiltinSkillsFrame, BundlesFrame } from "@sylo/protocol/client/frames";
import { podPackGlyphs } from "@/design/glyphs/pod-glyph";
import { resetPodFetch } from "./pod";
import { podApps, removePodApp, removePodOther, resetPodApps, setPodBuiltin, subscribePodApps, usePodApps, usePodBuiltins, usePodOthers } from "./pod-apps";
import { useKeptBundles } from "./pod-bundles-kept";
import { ART_RETRY_MS, type BundlesChat, registryOf, resetPodArt, syncPodBundles } from "./pod-bundles-sync";

const HASH = "a".repeat(64);
const item = (id: string, kind: "app" | "skill" | "soul", more: Partial<BundlesFrame["items"][number]> = {}): BundlesFrame["items"][number] => ({
  id,
  kind,
  title: id.toUpperCase(),
  subtitle: "x",
  source: "made",
  label: "Made by your Sylo",
  version: 1,
  hash: HASH,
  outside: false,
  ...more,
});
const frame = (items: BundlesFrame["items"], on = true): BundlesFrame => ({ type: "bundles", on, items });

function fake(first?: BundlesFrame) {
  const listeners = new Set<(f: BundlesFrame) => void>();
  const removed: string[] = [];
  const chat: BundlesChat = {
    bundles: first,
    onBundles: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    bundleRemove: (id) => {
      removed.push(id);
      return true;
    },
  };
  return { chat, removed, say: (f: BundlesFrame) => listeners.forEach((l) => l(f)), listeners };
}

const shownApps = () => {
  let ids: string[] = [];
  renderToStaticMarkup(createElement(() => ((ids = usePodApps().map((a) => a.id)), null)));
  return ids;
};
const shownOthers = () => {
  let ids: string[] = [];
  renderToStaticMarkup(createElement(() => ((ids = usePodOthers().map((o) => `${o.kind}:${o.id}${o.active ? "*" : ""}`)), null)));
  return ids;
};

afterEach(() => {
  resetPodApps();
  useKeptBundles.getState().keep(undefined);
  resetPodArt();
  resetPodFetch();
});

describe("registryOf", () => {
  it("gives an app its record id and its source line, and sorts skills and souls out", () => {
    const { apps, others } = registryOf(
      frame([
        item("usage", "app"),
        item("tidy", "app", { source: "github", label: "From github.com/o/tidy" }),
        item("dump", "app", { source: "file", label: "From a file" }),
        item("web", "app", { source: "url", label: "From example.com" }),
        item("brief", "skill", { source: "hub", label: "From the Hub" }),
        item("calm", "soul", { active: true }),
      ]),
    );
    expect(apps.map((a) => [a.id, a.source])).toEqual([
      ["a-usage", { kind: "own" }],
      ["a-tidy", { kind: "repo", repo: "o/tidy" }],
      ["a-dump", { kind: "file" }],
      ["a-web", { kind: "url", label: "From example.com" }],
    ]);
    expect(others.map((o) => [o.kind, o.id, o.active])).toEqual([
      ["skill", "brief", false],
      ["soul", "calm", true],
    ]);
  });
});

describe("syncPodBundles", () => {
  it("offers the registry as the frame says, replaces it with each frame and puts it away on stop", () => {
    const { chat, say } = fake(frame([item("usage", "app")]));
    const stop = syncPodBundles(chat);
    expect(shownApps()).toEqual(["a-usage"]);
    say(frame([item("usage", "app"), item("tidy", "app"), item("calm", "soul", { active: true })]));
    expect(shownApps()).toEqual(["a-usage", "a-tidy"]);
    expect(shownOthers()).toEqual(["soul:calm*"]);
    say(frame([]));
    expect(shownApps()).toEqual([]);
    stop();
    expect(podApps().map((a) => a.id)).toEqual([]);
  });

  it("holds the list it has when a connection brings the same one again, so the bar and the sidebar's apps are not drawn again on every return", () => {
    const same = () => frame([item("usage", "app"), item("calm", "soul", { active: true })]);
    const { chat, say } = fake(same());
    const stop = syncPodBundles(chat);
    const held = podApps();
    // a reader as React is one: drawn again when it is told and what it reads is another list
    let drawn = 0;
    let read = [shownApps().join(), shownOthers().join(), podApps()] as const;
    const stopReading = subscribePodApps(() => {
      const now = [shownApps().join(), shownOthers().join(), podApps()] as const;
      if (now[2] !== read[2] || now[0] !== read[0] || now[1] !== read[1]) drawn += 1;
      read = now;
    });
    for (let connection = 0; connection < 5; connection += 1) say(same());
    expect(podApps()).toBe(held);
    expect(drawn).toBe(0);
    // a list that says something else is taken, and drawn once
    say(frame([item("usage", "app", { title: "Renamed" }), item("calm", "soul", { active: true })]));
    expect(podApps()).not.toBe(held);
    expect(drawn).toBe(1);
    stopReading();
    stop();
  });

  it("keeps the list through a connection without a bundles frame, a stop and a new start; only on: false or a list without the item clears it", () => {
    const first = fake(frame([item("usage", "app"), item("tidy", "app")]));
    const stop = syncPodBundles(first.chat);
    expect(shownApps()).toEqual(["a-usage", "a-tidy"]);
    stop();
    const second = fake();
    const stopSecond = syncPodBundles(second.chat);
    expect(shownApps()).toEqual(["a-usage", "a-tidy"]);
    second.say(frame([item("usage", "app")]));
    expect(shownApps()).toEqual(["a-usage"]);
    stopSecond();
    const third = fake();
    syncPodBundles(third.chat);
    expect(shownApps()).toEqual(["a-usage"]);
    third.say(frame([], false));
    expect(shownApps()).toEqual([]);
    const fourth = fake();
    syncPodBundles(fourth.chat);
    expect(shownApps()).toEqual([]);
  });

  it("offers nothing where the edge says on: false, though the connection brought items before", () => {
    const { chat, say } = fake();
    syncPodBundles(chat);
    say(frame([item("usage", "app")]));
    expect(shownApps()).toEqual(["a-usage"]);
    say(frame([], false));
    expect(shownApps()).toEqual([]);
    expect(shownOthers()).toEqual([]);
  });

  it("reads the frame a connection brought before it started", () => {
    const { chat } = fake(frame([item("usage", "app")]));
    syncPodBundles(chat);
    expect(shownApps()).toEqual(["a-usage"]);
  });

  it("sends bundle_remove by the registry id: an app's record id loses its a- and a skill's stays", async () => {
    const { chat, removed, listeners } = fake(frame([item("usage", "app"), item("brief", "skill")]));
    const stop = syncPodBundles(chat);
    expect(await removePodApp("a-usage")).toBe(true);
    expect(await removePodOther("a-brief")).toBe(true);
    expect(removed).toEqual(["usage", "a-brief"]);
    stop();
    expect(listeners.size).toBe(0);
    expect(await removePodApp("a-usage")).toBe(false);
  });
});

describe("an app's glyph before its files come", () => {
  it("is the pack's closest fit to its name when one fits, and none (the default) when none does", () => {
    const { chat } = fake(frame([item("usage", "app", { title: "Claude usage" }), item("zeppelin", "app", { title: "Zeppelin" })]));
    const stop = syncPodBundles(chat);
    expect(podApps()[0]?.glyphs).toEqual(podPackGlyphs("chart-bar"));
    expect(podApps()[1]?.glyphs).toBeUndefined();
    stop();
  });
});

describe("each pod app's own art", () => {
  it("draws an app's glyphs and tile from its files, fetched once the list is known, instead of the grid glyph", async () => {
    const { podFilesHash } = await import("../features/apps-host/bundle");
    const { base64Of } = await import("../features/apps-host/inline");
    const enc = (text: string) => new TextEncoder().encode(text);
    const idle =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 19.5v-6M12 19.5v-14M18.5 19.5v-9"/></g></svg>';
    const solid =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="currentColor"><rect x="3.5" y="11.5" width="4" height="9" rx="1.25"/><rect x="10" y="4" width="4" height="16.5" rx="1.25"/></g></svg>';
    const files = { "glyph/idle.svg": enc(idle), "glyph/selected.svg": enc(solid), "icon.png": new Uint8Array([1, 2, 3]) };
    const hash = podFilesHash(files);
    const { chat } = fake(frame([item("usage", "app", { hash, title: "Zeppelin" })]));
    const sent: string[] = [];
    let hear: ((event: never) => void) | undefined;
    chat.bundleGet = (id) => {
      sent.push(id);
      const data = (path: string, bytes: Uint8Array, last: boolean) => ({
        kind: "data",
        data: {
          type: "bundle_data",
          id,
          hash,
          path,
          size: bytes.length,
          part: 1,
          parts: 1,
          files: 3,
          data: base64Of(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""),
          ...(last ? { last: true } : {}),
        },
      });
      queueMicrotask(() => {
        for (const [path, bytes] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) hear?.(data(path, bytes, path === "icon.png") as never);
      });
      return true;
    };
    chat.onPodApp = (listener) => {
      hear = listener as (event: never) => void;
      return () => {
        hear = undefined;
      };
    };
    const stop = syncPodBundles(chat);
    expect(podApps()[0]?.glyphs).toBeUndefined();
    await vi.waitFor(() => expect(podApps()[0]?.glyphs?.idle).toContain("currentColor"));
    expect(podApps()[0]?.icon).toBe("data:image/png;base64,AQID");
    expect(sent).toEqual(["usage"]);
    stop();
  });
});

describe("art that does not come", () => {
  it("asks for each app's files once, not again on every bundles frame, and again only after the wait", async () => {
    const apps = Array.from({ length: 11 }, (_, n) => item(`app${n}`, "app", { hash: `${n}`.padStart(64, "0") }));
    const { chat, say } = fake(frame(apps));
    const sent: string[] = [];
    let hear: ((event: never) => void) | undefined;
    chat.bundleGet = (id) => {
      sent.push(id);
      queueMicrotask(() => hear?.({ kind: "data", data: { type: "bundle_data", id, missing: true } } as never));
      return true;
    };
    chat.onPodApp = (listener) => {
      hear = listener as (event: never) => void;
      return () => {
        hear = undefined;
      };
    };
    let at = 1_000_000;
    const stop = syncPodBundles(chat, () => at);
    await vi.waitFor(() => expect(sent).toHaveLength(11));
    for (let n = 0; n < 30; n++) {
      say(frame(apps));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(sent).toHaveLength(11);
    at += ART_RETRY_MS;
    say(frame(apps));
    await vi.waitFor(() => expect(sent).toHaveLength(22));
    at += ART_RETRY_MS;
    say(frame(apps));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toHaveLength(22);
    stop();
  });
});

const skill = (id: string, more: Partial<BuiltinSkillsFrame["items"][number]> = {}): BuiltinSkillsFrame["items"][number] => ({
  id,
  title: id.toUpperCase(),
  subtitle: `${id} line`,
  asks: ["What for?"],
  needs: [],
  ...more,
});
const builtins = (items: BuiltinSkillsFrame["items"], on = true, more: Partial<BuiltinSkillsFrame> = {}): BuiltinSkillsFrame => ({
  type: "builtin_skills",
  on,
  items,
  ...more,
});

const shownBuiltins = () => {
  let list: string[] = [];
  renderToStaticMarkup(createElement(() => ((list = usePodBuiltins().map((b) => `${b.id}:${b.off ? "off" : "on"}${b.replaced ? ":replaced" : ""}`)), null)));
  return list;
};

describe("the built-in skills", () => {
  function chatWith(first?: BuiltinSkillsFrame) {
    const base = fake(frame([]));
    const heard = new Set<(f: BuiltinSkillsFrame) => void>();
    const sets: [string, boolean][] = [];
    const chat: BundlesChat = { ...base.chat, builtinSkills: first };
    chat.onBuiltinSkills = (l) => {
      heard.add(l);
      return () => heard.delete(l);
    };
    chat.builtinSkillSet = (id, on) => {
      sets.push([id, on]);
      return true;
    };
    return { ...base, chat, sets, tell: (f: BuiltinSkillsFrame) => heard.forEach((l) => l(f)), heard };
  }

  it("keeps the list whole, with off and replaced, and each frame replaces the last", () => {
    const { chat, tell } = chatWith(builtins([skill("brief"), skill("trips", { off: true }), skill("notes", { replaced: true })]));
    const stop = syncPodBundles(chat);
    expect(shownBuiltins()).toEqual(["brief:on", "trips:off", "notes:on:replaced"]);
    tell(builtins([skill("brief")]));
    expect(shownBuiltins()).toEqual(["brief:on"]);
    stop();
  });

  it("draws nothing while the edge says off or lists none, and a chat without the capability leaves it empty", () => {
    const { chat, tell } = chatWith(builtins([], false));
    const stop = syncPodBundles(chat);
    expect(shownBuiltins()).toEqual([]);
    tell(builtins([skill("brief")], true));
    expect(shownBuiltins()).toEqual(["brief:on"]);
    tell(builtins([], true));
    expect(shownBuiltins()).toEqual([]);
    stop();
    const bare = fake(frame([]));
    const stopBare = syncPodBundles(bare.chat);
    expect(shownBuiltins()).toEqual([]);
    stopBare();
  });

  it("flips a switch at once, sends builtin_skill_set, and the whole list that comes back settles it", async () => {
    const { chat, tell, sets } = chatWith(builtins([skill("brief")]));
    const stop = syncPodBundles(chat);
    const done = setPodBuiltin("brief", false);
    expect(shownBuiltins()).toEqual(["brief:off"]);
    expect(sets).toEqual([["brief", false]]);
    tell(builtins([skill("brief", { off: true })]));
    expect(await done).toBe(true);
    expect(shownBuiltins()).toEqual(["brief:off"]);
    stop();
  });

  it("flips back when the answer is refused, and when nothing could be sent", async () => {
    const { chat, tell } = chatWith(builtins([skill("brief")]));
    const stop = syncPodBundles(chat);
    const done = setPodBuiltin("brief", false);
    expect(shownBuiltins()).toEqual(["brief:off"]);
    tell(builtins([skill("brief")], true, { refused: true }));
    expect(await done).toBe(false);
    expect(shownBuiltins()).toEqual(["brief:on"]);
    chat.builtinSkillSet = () => false;
    expect(await setPodBuiltin("brief", false)).toBe(false);
    expect(shownBuiltins()).toEqual(["brief:on"]);
    stop();
  });

  it("never flips one an installed skill replaces", async () => {
    const { chat } = chatWith(builtins([skill("notes", { replaced: true })]));
    const stop = syncPodBundles(chat);
    void setPodBuiltin("notes", false);
    expect(shownBuiltins()).toEqual(["notes:on:replaced"]);
    stop();
  });
});

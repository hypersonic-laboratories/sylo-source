/**
 * A composer's "+", paste/drop and staging follow the composer's port when it has one (./state.ts `AttachRoute`): the port says whether it takes
 * attachments now and where a chip goes up. The main chat (no port) keeps the live chat's connection exactly; a real Remote port (attach, no put of its
 * own) keeps that same connection; the scripted host's port (attach and a put of its own) works with no chat linked and walks a chip to Ready.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AttachPart } from "@/core/chat/store";

const live = vi.hoisted(() => ({ chat: undefined as undefined | { chat: { takesAttachments: boolean; putAttachment: (part: unknown) => void } } }));
const pressed = vi.hoisted(() => ({ last: undefined as undefined | (() => void), said: [] as string[] }));

vi.mock("react-native", async () => ({
  ...(await import("react-native-web")),
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
}));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("@/design", () => ({
  announce: (words: string) => void pressed.said.push(words),
  haptic: () => {},
  useTheme: () => ({ colors: { bg: { muted: "#222" }, text: { secondary: "#999" } } }),
}));
vi.mock("@/ui", () => ({
  PressableScale: (props: { disabled?: boolean; accessibilityState?: { disabled?: boolean }; accessibilityLabel?: string; onPress?: () => void }) => {
    pressed.last = props.onPress;
    return createElement("span", {
      "data-label": props.accessibilityLabel,
      "data-disabled": String(props.disabled === true || props.accessibilityState?.disabled === true),
    });
  },
}));
vi.mock("@/core/errors/reporting", () => ({ reportError: () => {} }));
vi.mock("./AttachSheet", () => ({ AttachSheet: () => null }));
vi.mock("./pick", () => ({
  canCamera: () => false,
  fromRoll: () => [],
  pickFiles: async () => ({ picked: [] }),
  pickPhotos: async () => ({ picked: [] }),
  takePhoto: async () => ({ picked: [] }),
}));
vi.mock("./prepare", () => ({
  prepare: async (chip: { name: string; mime: string }) => ({ bytes: new Uint8Array(70_000).fill(1), name: chip.name, mime: chip.mime }),
}));
vi.mock("../live-chat", () => ({ liveChat: () => live.chat, sendLine: { poke: () => {} } }));

import { filePathOf } from "../../../../test-support/file-path";
import { AddAttachment } from "./AddAttachment";
import { clear } from "./notes";
import { type AttachPut, type AttachRoute, canAttachOver, holdAttachments, setChatAttachMax, staging } from "./state";

const plus = (own?: AttachRoute) => renderToStaticMarkup(createElement(AddAttachment, own === undefined ? {} : { own }));
const enabled = (own?: AttachRoute) => plus(own).includes('data-disabled="false"');
const linked = (takes: boolean) => {
  live.chat = { chat: { takesAttachments: takes, putAttachment: vi.fn() } };
};

/** What a composer holds while it is shown; let go of after each test. */
const releases: ((() => void) | undefined)[] = [];
const hold = (own: AttachRoute | undefined, focused = true, max?: number) => {
  const release = holdAttachments(own, max, focused);
  releases.push(release);
  return release;
};
/** A put as the scripted host's: each part is taken a beat later, and the last is kept. */
const stub = (): { put: AttachPut; parts: AttachPart[] } => {
  const parts: AttachPart[] = [];
  return {
    parts,
    put: (part, hear) => {
      parts.push(part);
      setTimeout(
        () =>
          hear(
            part.part >= part.parts
              ? { kind: "attach_result", opId: part.opId, attach: part.attach, outcome: "done", what: "file", mime: part.mime, size: part.total }
              : { kind: "attach_result", opId: part.opId, attach: part.attach, outcome: "part", received: part.part },
          ),
        0,
      );
    },
  };
};

beforeEach(() => {
  live.chat = undefined;
});
afterEach(() => {
  for (const release of releases.splice(0)) release?.();
  setChatAttachMax(8);
  staging.reset();
  vi.useRealTimers();
});

describe('the "+" follows the composer\'s port', () => {
  it("is enabled by a port that takes attachments with a put of its own, and no chat linked (the scripted host)", () => {
    expect(enabled({ put: () => {} })).toBe(true);
  });

  it("is off for a port that takes attachments over the chat's connection when no chat is linked", () => {
    expect(enabled({})).toBe(false);
  });

  it("is off with no port and no chat: the main chat signed out is unchanged", () => {
    expect(enabled(undefined)).toBe(false);
  });

  it("is on for the main chat and for a real Remote port exactly when the chat's connection takes attachments", () => {
    linked(true);
    expect(canAttachOver(undefined)).toBe(true);
    expect(canAttachOver({})).toBe(true);
    linked(false);
    expect(canAttachOver(undefined)).toBe(false);
    expect(canAttachOver({})).toBe(false);
    // a port's own put needs no chat
    expect(canAttachOver({ put: () => {} })).toBe(true);
  });
});

describe('a dimmed "+" says why it is off', () => {
  afterEach(() => {
    clear();
    pressed.said.length = 0;
  });

  it("in the line over the composer when it is pressed, the reason that was only a screen reader's hint", () => {
    expect(plus({ put: () => {} }).includes('data-disabled="false"')).toBe(true);
    const off = renderToStaticMarkup(createElement(AddAttachment, { own: { put: () => {} }, off: "Pictures and files need a folder" }));
    expect(off).toContain('data-disabled="true"');
    expect(pressed.said).toEqual([]);
    pressed.last?.();
    // the note line (./notes.ts `say`) shows it over the composer and a screen reader hears it
    expect(pressed.said).toEqual(["Pictures and files need a folder"]);
  });
});

describe("a real build uploads where it did", () => {
  it("the live Remote source has no put of its own, so its chips go up the chat's signed-in connection", () => {
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
    const read = (rel: string) => fs.readFileSync(filePathOf(new URL(rel, import.meta.url)), "utf8");
    expect(read("../../../apps/code/live.ts")).not.toMatch(/putAttachment/);
    expect(read("../../../apps/code/fixture.ts")).toMatch(/putAttachment: \(part, hear\)/);
  });
});

describe("a chip goes up where the port says", () => {
  const picked = { name: "notes.txt", mime: "text/plain", size: 70_000, kind: "file" as const, source: "x" };
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("a real Remote port (no put of its own) puts every part over the live chat, as the main chat does", async () => {
    linked(true);
    hold({});
    staging.add([picked]);
    await vi.waitFor(() => expect(live.chat?.chat.putAttachment).toHaveBeenCalled());
    const part = vi.mocked(live.chat?.chat.putAttachment ?? (() => {})).mock.calls[0]?.[0] as AttachPart;
    expect(part.name).toBe("notes.txt");
  });

  it("the main chat (no route) puts over the live chat too, and nothing goes up with no chat", async () => {
    staging.add([picked]);
    await settled();
    expect(staging.getSnapshot().chips[0]?.phase).toBe("queued");
    staging.reset();
    linked(true);
    staging.poke();
    staging.add([picked]);
    await vi.waitFor(() => expect(live.chat?.chat.putAttachment).toHaveBeenCalled());
  });

  it("a port's own put walks a chip to Ready with no network, and a send carries its reference", async () => {
    const own = stub();
    hold({ put: own.put });
    staging.add([picked]);
    await vi.waitFor(() => expect(staging.getSnapshot().chips[0]?.phase).toBe("ready"));
    // 70,000 bytes are two parts: each was taken, the last was kept
    expect(own.parts).toHaveLength(2);
    const chip = staging.getSnapshot().chips[0];
    expect(chip?.ref).toMatchObject({ kind: "file", name: "notes.txt", mime: "text/plain", size: 70_000 });
    expect(
      staging
        .detach()
        ?.refs()
        .map((ref) => ref.id),
    ).toEqual([chip?.ref?.id]);
  });

  it("a port that goes leaves the staging with the chat's connection again", async () => {
    hold({ put: () => {} })?.();
    staging.add([picked]);
    await settled();
    expect(staging.getSnapshot().chips[0]?.phase).toBe("queued");
  });
});

describe("the route belongs to the composer on screen", () => {
  const picked = { name: "notes.txt", mime: "text/plain", size: 1_000, kind: "file" as const, source: "x" };
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("one composer going while another has come (a screen replaced by another) does not clear the new one's route", async () => {
    const first = stub();
    const second = stub();
    const release1 = hold({ put: first.put });
    hold({ put: second.put });
    release1?.();
    staging.add([picked]);
    await vi.waitFor(() => expect(staging.getSnapshot().chips[0]?.phase).toBe("ready"));
    expect(second.parts.length).toBeGreaterThan(0);
    expect(first.parts).toHaveLength(0);
  });

  it("the limit of a port that goes is not reset under the port that came", () => {
    const release1 = hold({}, true, 3);
    hold({}, true, 2);
    release1?.();
    expect(staging.getSnapshot().max).toBe(2);
  });

  it("a composer that is not on screen (a hidden tab, a screen under another) holds nothing", async () => {
    const own = stub();
    expect(hold({ put: own.put }, false, 2)).toBeUndefined();
    expect(staging.getSnapshot().max).toBeGreaterThan(2);
    // the main chat's chip, staged while that composer is mounted but out of sight, goes over the live chat and never to its put
    linked(true);
    staging.add([picked]);
    await vi.waitFor(() => expect(live.chat?.chat.putAttachment).toHaveBeenCalled());
    expect(own.parts).toHaveLength(0);
  });

  it("a chip keeps the route it was staged under when the route changes before or while it goes up", async () => {
    const other = stub();
    linked(true);
    // staged under a real Remote port's route (the live chat's connection) ...
    hold({});
    staging.add([picked]);
    // ... another composer takes the route with a put of its own before the chip is prepared: the chip still goes over the live chat
    hold({ put: other.put });
    await vi.waitFor(() => expect(live.chat?.chat.putAttachment).toHaveBeenCalled());
    expect(other.parts).toHaveLength(0);
    // a chip staged now goes to the port holding the route now
    staging.add([picked]);
    await vi.waitFor(() => expect(other.parts.length).toBeGreaterThan(0));
  });

  it("a chip put by one port's own put is not left on another composer: it goes when the route held changes to a different put, and stays for the same one", async () => {
    const own = stub();
    hold({ put: own.put });
    staging.add([picked]);
    await vi.waitFor(() => expect(staging.getSnapshot().chips[0]?.phase).toBe("ready"));
    // the same put held again (the composer re-rendered): the chip stays
    hold({ put: own.put });
    expect(staging.getSnapshot().chips).toHaveLength(1);
    // the main chat takes over (nothing held): a chip that never reached the chat is not offered or sent there
    const release = hold({ put: stub().put });
    expect(staging.getSnapshot().chips).toHaveLength(0);
    // a chip over the chat's connection stays whoever holds
    linked(true);
    release?.();
    staging.add([picked]);
    expect(staging.getSnapshot().chips).toHaveLength(1);
    hold({ put: stub().put });
    expect(staging.getSnapshot().chips).toHaveLength(1);
  });

  it("a chip staged under a route that has nowhere to go waits, and does not hold up one that can", async () => {
    // a real Remote port with no chat linked: its chip waits; the next composer's own put takes its chip at once
    hold({});
    staging.add([picked]);
    await settled();
    expect(staging.getSnapshot().chips[0]?.phase).toBe("queued");
    const own = stub();
    hold({ put: own.put });
    staging.add([picked]);
    await vi.waitFor(() => expect(staging.getSnapshot().chips[1]?.phase).toBe("ready"));
    expect(staging.getSnapshot().chips[0]?.phase).toBe("queued");
  });
});

describe("the most one message holds follows the chat's connection (capability attach_eight)", () => {
  it("is 6 for a chat whose welcome did not name attach_eight, 8 for one that did", () => {
    setChatAttachMax(6);
    expect(staging.getSnapshot().max).toBe(6);
    setChatAttachMax(8);
    expect(staging.getSnapshot().max).toBe(8);
  });

  it("is held by a composer with a port: its own limit, else the chat's, and the chat's again when it goes", () => {
    setChatAttachMax(6);
    hold({ put: () => {} }, true, 4);
    expect(staging.getSnapshot().max).toBe(4);
    releases.pop()?.();
    expect(staging.getSnapshot().max).toBe(6);
    hold({ put: () => {} });
    expect(staging.getSnapshot().max).toBe(6);
  });

  it("is not moved by a connection that changes under a composer holding its own limit", () => {
    hold({ put: () => {} }, true, 4);
    setChatAttachMax(8);
    expect(staging.getSnapshot().max).toBe(4);
    releases.pop()?.();
    expect(staging.getSnapshot().max).toBe(8);
  });
});

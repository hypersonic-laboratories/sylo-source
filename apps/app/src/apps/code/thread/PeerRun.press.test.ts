/**
 * The press half of the fold (peer-message.render.test.ts has the closed markup): a message another session sent shows none of its words until its line is
 * pressed, all of them once it is, and none again after a second press. Run by the real reconciler (src/fx/test-hook-root.ts) over stand-ins that keep each
 * button's press and record the words drawn.
 */
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

const drawn = vi.hoisted(() => ({ buttons: new Map<string, { open: boolean; press: () => void }>(), words: [] as string[] }));

vi.stubGlobal("__DEV__", false);
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
  View: ({ children }: { children?: ReactNode }) => children ?? null,
  Pressable: (props: { accessibilityLabel: string; accessibilityState: { expanded: boolean }; onPress: () => void; children?: ReactNode }) => {
    drawn.buttons.set(props.accessibilityLabel, { open: props.accessibilityState.expanded, press: props.onPress });
    return props.children ?? null;
  },
}));
vi.mock("@/design", async () => {
  const tokens = await import("@/design/tokens");
  return { layout: tokens.layout, useTheme: () => ({ scheme: "light", colors: tokens.colors.light }) };
});
vi.mock("@/features/chat/bubble-style", () => ({ bubbleFill: () => "#fff" }));
vi.mock("@/features/chat/reply", () => ({ plainText: (text: string) => text }));
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => {} }));
vi.mock("@/ui", () => ({ Text: () => null }));
vi.mock("@/fx", () => ({
  StreamingText: ({ text }: { text: string }) => {
    drawn.words.push(text);
    return null;
  },
}));

import type { PeerMessage } from "./items";
import { PeerRun } from "./PeerRun";

const message = (id: string, from: string, text: string): PeerMessage => ({ kind: "peer", id, from, text });
const press = (label: string) => {
  const button = drawn.buttons.get(label);
  drawn.buttons.clear();
  drawn.words.length = 0;
  button?.press();
};

afterEach(() => {
  drawn.buttons.clear();
  drawn.words.length = 0;
});

describe("a folded message of another session", () => {
  it("shows no words until its line is pressed, all of them then, and none after a second press", () => {
    const root = hookRoot();
    root.render(createElement(PeerRun, { run: [message("p1", "Lighthouse", "Incident: the nightly job failed.")] }));
    expect(drawn.buttons.get("Message from Lighthouse")?.open).toBe(false);
    expect(drawn.words).toEqual([]);

    press("Message from Lighthouse");
    root.flush();
    expect(drawn.buttons.get("Message from Lighthouse")?.open).toBe(true);
    expect(drawn.words).toEqual(["Incident: the nightly job failed."]);

    press("Message from Lighthouse");
    root.flush();
    expect(drawn.buttons.get("Message from Lighthouse")?.open).toBe(false);
    expect(drawn.words).toEqual([]);
    root.unmount();
  });

  it("stays open when another message arrives after the one that is open", () => {
    const root = hookRoot();
    const first = message("p1", "Lighthouse", "first words");
    root.render(createElement(PeerRun, { run: [first] }));
    press("Message from Lighthouse");
    root.flush();
    expect(drawn.words).toEqual(["first words"]);

    drawn.buttons.clear();
    root.render(createElement(PeerRun, { run: [first, message("p2", "Build", "second words")] }));
    expect(drawn.buttons.get("2 messages from Lighthouse and Build")?.open).toBe(true);
    expect(drawn.buttons.has("Message from Build")).toBe(true);
    root.unmount();
  });

  it("opens a run to a line for each message, and each line to its own words", () => {
    const root = hookRoot();
    const run = [message("p1", "Lighthouse", "first words"), message("p2", "Lighthouse", "second words"), message("p3", "Build", "third words")];
    root.render(createElement(PeerRun, { run }));
    expect([...drawn.buttons.keys()]).toEqual(["3 messages from Lighthouse and Build"]);
    expect(drawn.words).toEqual([]);

    press("3 messages from Lighthouse and Build");
    root.flush();
    expect(drawn.buttons.get("3 messages from Lighthouse and Build")?.open).toBe(true);
    expect(drawn.buttons.get("Message from Build")?.open).toBe(false);
    expect(drawn.words).toEqual([]);

    press("Message from Build");
    root.flush();
    expect(drawn.words).toEqual(["third words"]);
    root.unmount();
  });
});

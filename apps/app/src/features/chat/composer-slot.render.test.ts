/**
 * The composer's trailing row, drawn by react-native-web (server render, no browser): the mic and the Send circle in every state of the main chat and of a Remote
 * thread (empty, words, pictures only, working). The mic is in every one; Send is in every one too, dimmed and not pressable with nothing to send. The mode each
 * state takes is worked out by the composer's own rules (./composer-rules.ts), as ./Composer.tsx composes them.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: web.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
  };
});
vi.mock("expo-symbols", () => ({
  SymbolView: ({ name }: { name: { web?: string } }) => createElement("span", { "data-glyph": name.web }),
}));
vi.mock("../../ui/index.ts", async () => ({ ...(await import("../../ui/Text.tsx")), ...(await import("../../ui/PressableScale.tsx")) }));
vi.mock("../../../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("../../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../../design/useReducedMotion", () => ({
  useReducedMotion: () => true,
  useAmbientMotion: () => false,
  useLivingMotion: () => false,
  useReduceTransparency: () => false,
}));
vi.mock("../../ui/useFontScale", () => ({ useFontScale: () => 1 }));
vi.mock("../../design/theme", async () => {
  const { colors, elevation } = await import("../../design/tokens");
  return {
    useTheme: () => ({
      scheme: "light",
      isDark: false,
      colors: colors.light,
      elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v.light])),
      light: { glow: { cta: "", picked: "" } },
      i: 0,
    }),
  };
});
// no take is on, and a take can be written down: the recorder, its pill and the notes over the row are not what is drawn here
vi.mock("../voice/use-voice-take.ts", () => ({ useVoiceTake: () => ({ state: { phase: "idle" }, controller: { start: () => {} } }) }));
vi.mock("../voice/VoiceNote.tsx", () => ({ VoiceNote: () => null }));
vi.mock("../voice/VoiceRecorderBar.tsx", () => ({ VoiceRecorderBar: () => null }));
vi.mock("../voice/recorder.web.ts", () => ({ warmRecorder: () => {} }));
vi.mock("../voice/ui-state.ts", () => ({ isLive: () => false }));
vi.mock("../voice/send.ts", () => ({ takeWriter: { available: () => true }, useTranscribesVoice: () => true }));
vi.mock("../../core/perf/marks", () => ({ markStart: () => {} }));

import { VoiceRow } from "../voice/VoiceRow.tsx";
import { type Mode, portHasSomething, portTakes, slotMode } from "./composer-rules.ts";
import { Trailing } from "./Trailing.tsx";

type Port = { disabled?: boolean; attachAlone?: boolean };

/** What the composer draws for a state: the row with its mic and its circle, in the mode the rules give. */
function row(mode: Mode, dictation: boolean): string {
  return renderToStaticMarkup(
    createElement(VoiceRow, {
      mode,
      dictation,
      onWords: () => {},
      trailing: createElement(Trailing, { mode, onPress: () => {}, liftRef: { current: () => {} }, name: "Sylo" }),
      children: createElement("span", { "data-field": "" }),
    }),
  );
}
/** The Send circle's own tag, with its accessibility, as drawn. */
const circle = (out: string): string => out.match(/<[^>]*data-testid="composer-send"[^>]*>/)?.[0] ?? "";
const sendOff = (out: string): boolean => /aria-disabled="true"/.test(circle(out));
const hasMic = (out: string): boolean => out.includes('data-testid="voice-mic"');

/** The main chat's four states, as ./Composer.tsx names them (`canSend`: words, or a staged picture). */
const chat = {
  empty: slotMode(false, false, false),
  text: slotMode(true, false, false),
  chips: slotMode(true, false, false),
  working: slotMode(false, true, false),
};
/** A Remote thread's: its port decides what is something to send, and the words alone otherwise. */
const remote = (port: Port, o: { text: boolean; chips: number; working?: boolean }): Mode =>
  slotMode(portTakes(port, portHasSomething(port, o.text, o.chips), true), o.working === true, false);

describe("the mic and Send, in every state of the main chat", () => {
  it.each([
    ["empty", chat.empty, true],
    ["words", chat.text, false],
    ["a picture only", chat.chips, false],
    ["working", chat.working, false],
  ] as const)("%s: the mic is drawn, and Send is off: %s", (_state, mode, off) => {
    const out = row(mode, false);
    expect(hasMic(out)).toBe(true);
    expect(circle(out)).not.toBe("");
    // working: the circle is Stop, pressable
    expect(sendOff(out)).toBe(off);
  });

  it("says Send, dimmed, when there is nothing to send, and Send when there is", () => {
    expect(circle(row("idle", false))).toContain('aria-label="Send"');
    expect(sendOff(row("idle", false))).toBe(true);
    expect(sendOff(row("send", false))).toBe(false);
    expect(circle(row("stop", false))).toContain('aria-label="Stop Sylo"');
  });
});

describe("the mic and Send, in every state of a Remote thread", () => {
  const takes: Port = { attachAlone: true };
  const older: Port = {};
  it.each([
    ["empty", remote(takes, { text: false, chips: 0 }), true],
    ["words", remote(takes, { text: true, chips: 0 }), false],
    ["a picture only, where the connection sends it alone", remote(takes, { text: false, chips: 1 }), false],
    ["a picture only, on an older connection", remote(older, { text: false, chips: 1 }), true],
    ["working", remote(takes, { text: false, chips: 0, working: true }), false],
  ] as const)("%s: the mic is drawn, and Send is off: %s", (_state, mode, off) => {
    const out = row(mode, true);
    expect(hasMic(out)).toBe(true);
    expect(sendOff(out)).toBe(off);
  });

  it("draws the mic and Send in the same places in every state: nothing moves when words appear or a turn starts", () => {
    const apart = (mode: Mode) => row(mode, true).replace(/<button[^>]*data-testid="composer-send"[\s\S]*?<\/button>/, "<send/>");
    expect(apart("idle")).toContain("<send/>");
    expect(apart("idle")).toContain("translateX(-40px)");
    expect(apart("send")).toBe(apart("idle"));
    expect(apart("stop")).toBe(apart("idle"));
  });
});

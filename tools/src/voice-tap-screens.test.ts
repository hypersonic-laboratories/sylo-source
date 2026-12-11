import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A voice message is made by a tap on the mic, then stopped, sent or thrown away from a pill in the capsule, as ChatGPT and Sylo RS do it. These
// hold the line in the app's source: nothing of the old hold-to-record is left, and the mic starts a take from a press.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const VOICE = join(APP, "features/voice");
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const own = readdirSync(VOICE).filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".test.ts"));

describe("voice messages are tap to record", () => {
  it("has no hold gesture left: no pan, no long press, no slide zones, no lock", () => {
    for (const name of own) {
      expect(source(`features/voice/${name}`), name).not.toMatch(/PanResponder|onLongPress|panHandlers|GestureDetector|onPanResponder|zoneAt|releaseIn/);
    }
    expect(own).not.toContain("gesture.ts");
    expect(own).not.toContain("VoicePad.tsx");
    expect(source("features/chat/Composer.tsx")).not.toMatch(/VoicePad/);
  });

  it("says nothing of holding, sliding or locking, to a person or a screen reader", () => {
    for (const name of own) {
      expect(source(`features/voice/${name}`), name).not.toMatch(/Hold to record|Slide to cancel|Release to cancel|lockWhenOpen|HOLD_HINT/i);
    }
    expect(source("features/voice/phrases.ts")).not.toMatch(/MIC_HINT = ".*(hold|slide|let go)/i);
  });

  it("starts a take from the mic's press", () => {
    expect(source("features/voice/VoiceMic.tsx")).toMatch(/onPress=\{\(\) => \{\s*markStart\("voice"\);\s*void take\.controller\.start\(\);\s*\}\}/);
  });

  it("gives the pill a discard, a stop and a send, each named for a screen reader", () => {
    const pill = source("features/voice/VoiceRecorderBar.tsx");
    for (const id of ["voice-discard", "voice-stop", "voice-send"]) {
      expect(pill).toContain(id);
    }
    const words = source("features/voice/phrases.ts");
    for (const label of ["Discard recording", "Stop recording", "Send voice message"]) {
      expect(words).toContain(label);
    }
  });
});

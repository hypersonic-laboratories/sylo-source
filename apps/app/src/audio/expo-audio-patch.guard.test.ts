import { describe, expect, it } from "vitest";

// Android 13 and later draw a media card's buttons from the session's standard actions (previous 0x10, next 0x20) and its custom actions. media3 removes
// the two standard ones from the platform state when the media button preferences are not empty and one holds their slot, and a button with a player
// command never becomes a custom action on this service's path: the card then shows no previous and next. The patch therefore sets both lists empty
// with `showTrackButtons` and lets the session's commands advertise the actions.
// the app's tests have no Node types: the one call this makes, typed here (as nav/bar-five-cap.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const patch = fs.readFileSync(new URL("../../../../patches/expo-audio@57.0.5.patch", import.meta.url), "utf8");
const added = patch
  .split("\n")
  .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
  .join("\n");

describe("the expo-audio patch's track buttons", () => {
  it("adds no previous, next or seek button to the session's lists", () => {
    expect(added).not.toContain("ICON_PREVIOUS");
    expect(added).not.toContain("ICON_NEXT");
    expect(added).not.toContain("setPlayerCommand(Player.COMMAND_SEEK_TO_");
    expect(added).not.toContain("SLOT_BACK");
    expect(added).not.toContain("SLOT_FORWARD");
  });

  it("empties both lists for the track buttons and returns before any other button", () => {
    const block =
      /showTrackButtons == true\) \{\n\+\s+session\.setCustomLayout\(emptyList\(\)\)\n\+\s+session\.setMediaButtonPreferences\(emptyList\(\)\)\n\+\s+return\n/;
    expect(patch).toMatch(block);
  });

  it("keeps the four track commands on the session player and both remote events", () => {
    expect(added).toContain("private val TRACK_COMMANDS = intArrayOf(");
    for (const command of ["SEEK_TO_NEXT,", "SEEK_TO_NEXT_MEDIA_ITEM,", "SEEK_TO_PREVIOUS,", "SEEK_TO_PREVIOUS_MEDIA_ITEM"]) {
      expect(added).toContain(`Player.COMMAND_${command}`);
    }
    for (const command of ["SEEK_TO_PREVIOUS_MEDIA_ITEM", "SEEK_TO_NEXT_MEDIA_ITEM", "SEEK_TO_PREVIOUS", "SEEK_TO_NEXT"]) {
      expect(added).toContain(`add(Player.COMMAND_${command})`);
    }
    expect(added).toContain("player.emitRemote(next: true)");
    expect(added).toContain("currentPlayer?.emitRemote(true)");
    expect(added).toContain("override fun seekToNext() = owner.emitRemote(true)");
    expect(added).toContain("override fun seekToPrevious() = owner.emitRemote(false)");
  });

  it("stays behind the option, off by default", () => {
    expect(added).toContain("@Field val showTrackButtons: Boolean = false");
    expect(added).toContain("@Field var showTrackButtons: Bool = false");
  });
});

// expo-audio 57 ships a precompiled Android library and Gradle links that, so a patch to its Kotlin source is ignored unless autolinking is told to build
// the package from source: the first v4 build carried the stock service for this reason.
describe("the expo-audio patch reaches the Android build", () => {
  it("builds expo-audio from source", () => {
    const pkg = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      expo?: { autolinking?: { android?: { buildFromSource?: string[] } } };
    };
    expect(pkg.expo?.autolinking?.android?.buildFromSource).toContain("expo-audio");
  });
});

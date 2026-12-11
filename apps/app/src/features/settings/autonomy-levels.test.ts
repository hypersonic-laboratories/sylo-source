// Settings → Autonomy's level list: each row's words, the checked one, and that a press still goes to your Sylo and then to the page's own
// handler (where Transcendence signs the call envelope with the presence key, and any other level withdraws it).
import { describe, expect, it, vi } from "vitest";

import type { AutonomyShown } from "@/features/autonomy/source";
import { filePathOf } from "../../../test-support/file-path";
import { LEVEL_EMOJI, levelLine, levelRows, pickerOf, pressLevel } from "./autonomy-levels";

const shown = { level: "proactive" } as unknown as AutonomyShown;

describe("the level rows", () => {
  it("are the three levels in order, each with its emoji and one line", () => {
    const rows = levelRows("proactive");
    expect(rows.map((r) => r.level)).toEqual(["conservative", "proactive", "transcendence"]);
    expect(rows.map((r) => r.emoji)).toEqual(["🐢", "🏃", "✨"]);
    expect(LEVEL_EMOJI.transcendence).toBe("✨");
    expect(levelLine("conservative")).toBe("Asks before it starts work or changes what it keeps");
    expect(levelLine("proactive")).toBe("Gets on with it; sending or paying needs your yes");
    for (const line of (["conservative", "proactive", "transcendence"] as const).map(levelLine)) {
      expect(line).not.toMatch(/\b(agents?|assistants?|bots?)\b/i);
      expect(line).not.toMatch(/[—–]/);
    }
  });

  it("check the level held, and only it", () => {
    for (const level of ["conservative", "proactive", "transcendence"] as const) {
      expect(
        levelRows(level)
          .filter((r) => r.checked)
          .map((r) => r.level),
      ).toEqual([level]);
    }
  });

  it("check none where there is no level to show", () => {
    expect(levelRows(undefined).some((r) => r.checked)).toBe(false);
  });
});

describe("a press on a row", () => {
  it("sends the change to your Sylo, then hands the level to the page (which signs the envelope for Transcendence)", () => {
    const order: string[] = [];
    const choose = vi.fn(() => order.push("choose"));
    const source = { does: { choose } } as never;
    const onChoose = vi.fn(() => order.push("onChoose"));
    expect(pressLevel({ disabled: false, shown, source, onChoose }, "transcendence")).toBe(true);
    expect(choose).toHaveBeenCalledWith(shown, "transcendence");
    expect(onChoose).toHaveBeenCalledWith("transcendence");
    expect(order).toEqual(["choose", "onChoose"]);
  });

  it("does nothing while there is no level to change or the list is off", () => {
    const choose = vi.fn();
    const source = { does: { choose } } as never;
    const onChoose = vi.fn();
    expect(pressLevel({ disabled: true, shown, source, onChoose }, "conservative")).toBe(false);
    expect(pressLevel({ disabled: false, shown: undefined, source, onChoose }, "conservative")).toBe(false);
    expect(choose).not.toHaveBeenCalled();
    expect(onChoose).not.toHaveBeenCalled();
  });
});

describe("the page", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
  const read = (f: string) => fs.readFileSync(filePathOf(new URL(f, import.meta.url)), "utf8");

  it("draws the list in place of the track and the other choices, and signs through the level's own handler", () => {
    const page = read("./AutonomyScreen.tsx");
    expect(page).toContain("<AutonomyLevels onChoose={chosen} />");
    expect(page).not.toContain("AutonomyControl");
    expect(page).not.toContain("The other choices");
    expect(page).toMatch(/levelMove\(next, useCalls\.getState\(\)\.envelope\)/);
  });

  it("marks each row a radio with its checked state, in the list and in the slider alike", () => {
    const list = read("./AutonomyList.tsx");
    expect(list).toContain('accessibilityRole="radio"');
    expect(list).toContain("checked: row.checked");
    const slider = read("./autonomy-slider/AutonomySlider.tsx");
    expect(slider).toContain('accessibilityRole="radio"');
    expect(slider).toContain("checked: i === index");
  });

  it("gives both pickers one radiogroup, the same testIDs and the same words for each radio", () => {
    for (const f of ["./AutonomyList.tsx", "./autonomy-slider/AutonomySlider.tsx"]) {
      const src = read(f);
      expect(src.match(/accessibilityRole="radiogroup"/g)?.length).toBe(1);
      expect(src).toContain("testID={`autonomy-${");
      expect(src).toMatch(/accessibilityLabel=\{`\$\{LEVEL\[\w+(\.level)?\]\.title\}\. \$\{/);
    }
  });

  it("draws one picker or the other on the same state and the same press, the note under either", () => {
    const levels = read("./AutonomyLevels.tsx");
    expect(levels).toContain("RELEASE.settings.autonomySlider");
    expect(levels).toContain("<AutonomySlider view={view} press={press} /> : <AutonomyList view={view} press={press} />");
    expect(levels).toContain("dev.picker");
  });
});

describe("the picker switch", () => {
  it("draws the slider while it is on, and the list it replaced when it is off", () => {
    expect(pickerOf(true)).toBe("slider");
    expect(pickerOf(false)).toBe("list");
  });

  it("lets a dev link name either one, and ignores anything else", () => {
    expect(pickerOf(true, "list")).toBe("list");
    expect(pickerOf(false, "slider")).toBe("slider");
    expect(pickerOf(true, "nonsense")).toBe("slider");
    expect(pickerOf(false, "")).toBe("list");
  });
});

describe("the slider", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
  const src = fs.readFileSync(filePathOf(new URL("./autonomy-slider/AutonomySlider.tsx", import.meta.url)), "utf8");

  it("commits only on a release, a tap or a key, never while the thumb is moving", () => {
    // the drag's updates only move the thumb; the release is the one place a drag reaches `commit`
    const update = src.slice(src.indexOf("onUpdate:"), src.indexOf("onDeactivate:"));
    expect(update).not.toContain("commit");
    expect(src.slice(src.indexOf("onDeactivate:"), src.indexOf("onFinalize:"))).toContain("scheduleOnRN(commit, to)");
  });

  it("is a radio group, not an adjustable (each step would commit, and Face ID would come up mid-swipe)", () => {
    expect(src).not.toMatch(/accessibilityRole="adjustable"|accessibilityActions/);
  });

  it("hides the thumb and its copies of the words from assistive tech, so nothing is read twice", () => {
    const thumb = src.slice(src.indexOf("<GestureDetector"), src.indexOf("</GestureDetector>"));
    expect(thumb).toContain('importantForAccessibility="no-hide-descendants"');
    expect(thumb).toContain("accessibilityElementsHidden");
  });

  it("mounts nothing that moves on its own under Reduce Motion", () => {
    expect(src).toContain("const deepHeld = index === STOPS - 1 && !reduced");
    expect(src).toContain("(near || index === STOPS - 1) && !reduced");
    expect(src).toMatch(/plays > 0 && !reduced \? <Flourish/);
    // a commit's moment (the Flourish's count) is never taken under Reduce Motion
    expect(src).toMatch(/before === index \|\| reduced\) return;\n\s+if \(index === STOPS - 1\) setPlays/);
    expect(src).toContain("calm.get() === 1 ? withTiming(to, calmRelease)");
  });
});

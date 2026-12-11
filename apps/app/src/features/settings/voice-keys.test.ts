import ts from "typescript";
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { familyIndex, VOICE_FAMILIES, VOICES, type VoiceId } from "./voice";
import { voiceArrow, voiceDomId } from "./voice-keys";

const IDS: VoiceId[] = VOICES.map((v) => v.id);
const WITH_OWN: VoiceId[] = [...IDS, "own"];
const arrow = (key: string, from: string | undefined, ids = IDS, disabled = false) => voiceArrow({ key, targetId: from, ids, disabled });

describe("arrow keys on the voices", () => {
  test("only act when focus is on a voice: not the family tabs, Hear, Delete or anything else", () => {
    for (const target of [undefined, "", "phone-voice-tabs", "Hear Aster", "delete", "phone-voice-nobody"]) {
      expect(arrow("ArrowRight", target)).toBeUndefined();
      expect(arrow("ArrowLeft", target)).toBeUndefined();
    }
    expect(arrow("ArrowRight", voiceDomId("aster"))?.next).toBe("hazel");
  });

  test("other keys are left alone, and nothing moves while the setting is disabled", () => {
    expect(arrow("Tab", voiceDomId("aster"))).toBeUndefined();
    expect(arrow("Enter", voiceDomId("aster"))).toBeUndefined();
    expect(arrow("ArrowRight", voiceDomId("aster"), IDS, true)).toBeUndefined();
  });

  test("it moves from the voice that has focus, not from the saved one", () => {
    expect(arrow("ArrowRight", voiceDomId("rowan"))?.next).toBe("robin");
    expect(arrow("ArrowLeft", voiceDomId("rowan"))?.next).toBe("linden");
  });

  test("across a family edge the next voice's tab comes with it, so it is drawn when it takes the focus", () => {
    const right = arrow("ArrowRight", voiceDomId("linden"));
    expect(right).toEqual({ next: "rowan", tab: 1, focusId: voiceDomId("rowan") });
    const left = arrow("ArrowLeft", voiceDomId("rowan"));
    expect(left).toEqual({ next: "linden", tab: 0, focusId: voiceDomId("linden") });
    // every move names a tab that draws its target, for every voice in both directions
    for (const from of IDS) {
      for (const key of ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"]) {
        const move = arrow(key, voiceDomId(from), WITH_OWN);
        expect(move).toBeDefined();
        if (move?.next === "own") expect(move.tab).toBeUndefined();
        else expect(VOICE_FAMILIES[move?.tab ?? -1]?.voices.some((v) => v.id === move?.next)).toBe(true);
        expect(move?.focusId).toBe(voiceDomId(move?.next as VoiceId));
      }
    }
  });

  test("it wraps, and your own voice sits last once it is made", () => {
    expect(arrow("ArrowRight", voiceDomId("heron"))?.next).toBe("aster");
    expect(arrow("ArrowRight", voiceDomId("heron"), WITH_OWN)?.next).toBe("own");
    expect(arrow("ArrowRight", voiceDomId("own"), WITH_OWN)?.next).toBe("aster");
    expect(arrow("ArrowLeft", voiceDomId("aster"), WITH_OWN)?.next).toBe("own");
    expect(familyIndex("own")).toBeUndefined();
  });
});

describe("VoiceSection wires the keys as voice-keys.ts expects", () => {
  const source = ts.sys.readFile(filePathOf(new URL("./VoiceSection.tsx", import.meta.url))) ?? "";
  const start = source.indexOf("const onKeyDown = ");
  const handler = source.slice(start, source.indexOf("// after the render that draws the voice"));

  test("the handler is found", () => {
    expect(start).toBeGreaterThan(-1);
    expect(handler).toMatch(/voiceArrow\(/);
  });

  test("the tab that holds the next voice moves in the same handler as the choice, so the voice is drawn when it takes the focus", () => {
    expect(handler).toMatch(/if \(move\.tab !== undefined\) setTab\(move\.tab\);/);
    expect(handler.indexOf("setTab(move.tab)")).toBeLessThan(handler.indexOf("focusNext.current = move.focusId"));
  });

  test("an arrow acts only for the element that has focus: the target's own id decides, never a stand-in, and no move means the key is left alone", () => {
    expect(handler).toMatch(/targetId: e\.target\?\.id/);
    expect(handler).not.toMatch(/voiceDomId\(/);
    expect(handler).not.toMatch(/targetId: (value|own|ids)/);
    // nothing is chosen, prevented or stopped before the move is known
    expect(handler.indexOf("if (!move) return;")).toBeGreaterThan(-1);
    expect(handler.indexOf("if (!move) return;")).toBeLessThan(handler.indexOf("preventDefault()"));
    expect(handler.indexOf("if (!move) return;")).toBeLessThan(handler.indexOf("onChoose(move.next)"));
    // the disabled setting is passed on, so a disabled section chooses nothing
    expect(handler).toMatch(/disabled/);
  });

  test("the voice tiles and your own voice's row are the only elements that carry a voice id, so only they can start a move", () => {
    const ids = source.match(/nativeID=\{[^}]*\}/g) ?? [];
    expect(ids.sort()).toEqual(['nativeID={voiceDomId("own")}', "nativeID={voiceDomId(voice.id)}"].sort());
    expect(source).not.toMatch(/\bid=\{voiceDomId/);
  });
});

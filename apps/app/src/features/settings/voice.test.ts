import { callVoiceFamilies } from "@sylo/protocol/client/call";
import { describe, expect, it } from "vitest";
import { familyIndex, familyWords, VOICE_FAMILIES, VOICES, voiceName } from "./voice";

describe("your Sylo's voices in Settings", () => {
  it("are the protocol's twelve, as four even families of three in its order, each with its family's line", () => {
    expect(VOICE_FAMILIES.map((family) => family.voices.map((voice) => voice.id))).toEqual(callVoiceFamilies.map((family) => [...family]));
    expect(VOICE_FAMILIES.map((family) => family.line)).toEqual(["Warm and unhurried", "Bright and quick", "Low and calm", "Clear and crisp"]);
    for (const family of VOICE_FAMILIES) {
      expect(family.voices.every((voice) => voice.line === family.line)).toBe(true);
    }
    expect(VOICES).toHaveLength(12);
  });

  it("names each voice by its own name alone, never the line provider's", () => {
    for (const voice of VOICES) {
      expect(voice.name).toBe(voice.id.charAt(0).toUpperCase() + voice.id.slice(1));
      expect(voiceName(voice.id)).toBe(voice.name);
    }
    const provider = ["Maeve", "Doris", "Leo", "Molly", "Sunny", "Colby", "Callie", "Howard", "Steven", "Clara", "Graham", "Harvey"];
    expect(VOICES.filter((voice) => provider.includes(voice.name))).toEqual([]);
    expect(voiceName("own")).toBe("Your voice");
  });

  it("gives each voice an orb of its own", () => {
    expect(new Set(VOICES.map((voice) => voice.orb.join())).size).toBe(12);
  });

  it("finds the tab a voice sits under, and none for your own", () => {
    expect(familyWords()).toHaveLength(VOICE_FAMILIES.length);
    expect(familyIndex("aster")).toBe(0);
    expect(familyIndex("finch")).toBe(1);
    expect(familyIndex("moss")).toBe(2);
    expect(familyIndex("heron")).toBe(3);
    expect(familyIndex("own")).toBeUndefined();
    for (const [at, family] of VOICE_FAMILIES.entries()) for (const voice of family.voices) expect(familyIndex(voice.id)).toBe(at);
  });
});

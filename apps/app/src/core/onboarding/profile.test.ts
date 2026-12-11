import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { chosen, heard, type KnownProfile, loadProfile, nameProblem, personNameProblem, personOnly, saveProfile } from "./profile.ts";

describe("nameProblem", () => {
  it("takes a name of one to 24 characters, as the person sees them", () => {
    expect(nameProblem("Sylo")).toBeUndefined();
    expect(nameProblem("  Pip  ")).toBeUndefined();
    expect(nameProblem("😀".repeat(24))).toBeUndefined();
    expect(nameProblem("   ")).toBe("empty");
    expect(nameProblem("x".repeat(25))).toBe("too_long");
    expect(nameProblem("bad\u0007name")).toBe("malformed");
    expect(nameProblem("half \ud83d")).toBe("malformed");
  });
});

describe("personNameProblem", () => {
  it("takes a name of one to 40 characters, as the person sees them", () => {
    expect(personNameProblem("Hamed")).toBeUndefined();
    expect(personNameProblem("😀".repeat(40))).toBeUndefined();
    expect(personNameProblem(" ")).toBe("empty");
    expect(personNameProblem("x".repeat(41))).toBe("too_long");
    expect(personNameProblem("Ha\u0007med")).toBe("malformed");
  });

  it("refuses what your Sylo would refuse: a hidden format character or a line separator, never the joiners", () => {
    expect(personNameProblem("Ha\u202Emed")).toBe("malformed");
    expect(personNameProblem("Ha\u2028med")).toBe("malformed");
    // biome-ignore lint/security/noSecrets: a Persian name, not a secret.
    expect(personNameProblem("محمد\u200Cرضا")).toBeUndefined();
  });
});

describe("what the person would like to be called", () => {
  const pip = { character: "hedgehog", name: "Pip" };

  it("is held as your Sylo says it, and none once it holds none", () => {
    expect(heard(undefined, { ...pip, personName: "Hamed" })).toEqual({ ...pip, personName: "Hamed", isHeld: true });
    expect(heard({ ...pip, personName: "Hamed", isHeld: true }, pip)).toEqual({ ...pip, isHeld: true });
  });

  it("set here, waits until your Sylo shows it, a name taken away included", () => {
    const waiting = chosen({ ...pip, personName: " Hamed " });
    expect(waiting).toEqual({ ...pip, personName: "Hamed", isHeld: false });
    expect(heard(waiting, pip)).toBe(waiting);
    expect(heard(waiting, { ...pip, personName: "Hamed" })).toEqual({ ...pip, personName: "Hamed", isHeld: true });
    const away = chosen({ ...pip, personName: null });
    expect(heard(away, { ...pip, personName: "Hamed" })).toBe(away);
    expect(heard(away, pip)).toEqual({ ...pip, isHeld: true });
  });

  it("left unsaid here, takes whatever your Sylo holds once it shows the name and look", () => {
    expect(heard(chosen(pip), { ...pip, personName: "Hamed" })).toEqual({ ...pip, personName: "Hamed", isHeld: true });
  });

  it("is kept with the profile, and one kept before it, or one that can't be a name, says nothing of it", async () => {
    const store = memoryStore();
    await saveProfile(store, { ...pip, personName: " Hamed ", isHeld: false });
    expect(await loadProfile(store)).toEqual({ ...pip, personName: "Hamed", isHeld: false });
    await saveProfile(store, { ...pip, personName: null, isHeld: false });
    expect(await loadProfile(store)).toEqual({ ...pip, personName: null, isHeld: false });
    await store.set("sylo.profile", JSON.stringify({ ...pip, personName: null, held: true }));
    expect(await loadProfile(store)).toEqual({ ...pip, isHeld: true });
    await store.set("sylo.profile", JSON.stringify({ ...pip, personName: "x".repeat(41), held: true }));
    expect(await loadProfile(store)).toEqual({ ...pip, isHeld: true });
  });
});

describe("what your Sylo says it holds", () => {
  const pip = { character: "hedgehog", name: "Pip" };
  const bramble = { character: "hedgehog", name: "Bramble" };

  it("is what this device knows from then on, when it knew nothing", () => {
    expect(heard(undefined, pip)).toEqual({ ...pip, isHeld: true });
  });

  it("settles a name given here once your Sylo shows it", () => {
    expect(heard(chosen(pip), { ...pip })).toEqual({ ...pip, isHeld: true });
  });

  it("leaves a name given here waiting while your Sylo still shows another, so it goes again", () => {
    const waiting = chosen(bramble);
    expect(heard(waiting, pip)).toBe(waiting);
  });

  it("replaces what it held before, when another device changed it", () => {
    expect(heard({ ...pip, isHeld: true }, bramble)).toEqual({ ...bramble, isHeld: true });
  });

  it("changes nothing, as the same object, when it says what this device already holds", () => {
    const known: KnownProfile = { ...pip, isHeld: true };
    const said = { type: "profile", ...pip, at: 1 };
    expect(heard(known, said)).toBe(known);
  });

  it("keeps a chosen name trimmed and waiting", () => {
    expect(chosen({ character: "hedgehog", name: "  Pip " })).toEqual({ character: "hedgehog", name: "Pip", isHeld: false });
  });
});

describe("the stored profile", () => {
  it("is kept trimmed with whether your Sylo holds it, and read back; a bad name or character is none", async () => {
    const store = memoryStore();
    expect(await loadProfile(store)).toBeUndefined();
    await saveProfile(store, { character: "hedgehog", name: "  Pip ", isHeld: false });
    expect(await loadProfile(store)).toEqual({ character: "hedgehog", name: "Pip", isHeld: false });
    await saveProfile(store, { character: "hedgehog", name: "Pip", isHeld: true });
    expect(await loadProfile(store)).toEqual({ character: "hedgehog", name: "Pip", isHeld: true });
    await store.set("sylo.profile", JSON.stringify({ character: "hedgehog", name: "", held: true }));
    expect(await loadProfile(store)).toBeUndefined();
    await store.set("sylo.profile", JSON.stringify({ character: "not an id", name: "Pip", held: true }));
    expect(await loadProfile(store)).toBeUndefined();
    await store.set("sylo.profile", "not json");
    expect(await loadProfile(store)).toBeUndefined();
  });

  it("takes any well-formed character id, held or set here: the app offers looks beyond these six (its plush shape bots)", async () => {
    const store = memoryStore();
    await store.set("sylo.profile", JSON.stringify({ character: "dragon", name: "Pip", held: true }));
    expect(await loadProfile(store)).toEqual({ character: "dragon", name: "Pip", isHeld: true });
    // a bot chosen here and not yet taken by your Sylo survives a quit, so it still goes to your Sylo (and the walk doesn't ask again)
    await saveProfile(store, { character: "star", name: "Pip", isHeld: false });
    expect(await loadProfile(store)).toEqual({ character: "star", name: "Pip", isHeld: false });
    await store.set("sylo.profile", JSON.stringify({ character: "not an id", name: "Pip", held: false }));
    expect(await loadProfile(store)).toBeUndefined();
  });

  it("reads one kept before your Sylo held profiles as waiting, so it reaches your Sylo", async () => {
    const store = memoryStore();
    await store.set("sylo.profile", JSON.stringify({ character: "hedgehog", name: "Pip" }));
    expect(await loadProfile(store)).toEqual({ character: "hedgehog", name: "Pip", isHeld: false });
  });
});

describe("personOnly", () => {
  it("is the person's name when your Sylo holds no name or look of its own, so it is no profile of the Sylo's", () => {
    expect(personOnly({ name: "", character: "", personName: " Mira " })).toBe("Mira");
  });

  it("is nothing for a profile with a name or a look, or with no name for the person", () => {
    expect(personOnly({ name: "Juno", character: "hedgehog", personName: "Mira" })).toBeUndefined();
    expect(personOnly({ name: "", character: "", personName: null })).toBeUndefined();
    expect(personOnly({ name: "", character: "" })).toBeUndefined();
  });
});

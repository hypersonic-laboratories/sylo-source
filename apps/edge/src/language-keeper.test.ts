// The language the person set their app to (`LanguageKeeper`): sealed with their other words once keys are held, read back from the sealed value by a keeper with
// no memory (as after hibernation) and only while a key opens it, never in the clear; and what the prompt is told of it, in lab alone.
import { describe, expect, it } from "vitest";
import { LANGUAGE_KEY, LanguageKeeper, primaryLanguage } from "./language-keeper.ts";
import { languageForPrompt } from "./profile.ts";
import { CountingSealer } from "./test-sealer.ts";

function storage() {
  const values = new Map<string, unknown>();
  return {
    values,
    kv: {
      get: (key: string) => values.get(key),
      put: (key: string, value: unknown) => {
        values.set(key, value);
      },
      delete: (key: string) => {
        values.delete(key);
      },
    },
  };
}

const keeperOn = (kept: ReturnType<typeof storage>, sealer: CountingSealer) => new LanguageKeeper({ kv: kept.kv, keys: () => sealer });

describe("the language of a tag", () => {
  it("is the primary language, lower-case, or none for a tag that names none", () => {
    expect(primaryLanguage("ko")).toBe("ko");
    expect(primaryLanguage("es-419")).toBe("es");
    expect(primaryLanguage("ZH_Hant_TW")).toBe("zh");
    expect(primaryLanguage("fil")).toBe("fil");
    for (const tag of ["", "k", "x-private", "1234", "abcd"]) {
      expect(primaryLanguage(tag), tag).toBeUndefined();
    }
  });
});

describe("the language keeper", () => {
  it("seals what the app tells once keys are held, and keeps nothing in the clear", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    const keeper = keeperOn(kept, sealer);
    expect(keeper.tell("ko-KR")).toBe(true);
    expect(sealer.seals).toBe(1);
    const held = kept.values.get(LANGUAGE_KEY);
    expect(held).toBeInstanceOf(Uint8Array);
    expect(kept.values.size).toBe(1);
    // told again: not sealed again
    keeper.tell("ko");
    expect(sealer.seals).toBe(1);
    keeper.tell("es");
    expect(sealer.seals).toBe(2);
    expect(keeper.read()).toBe("es");
  });

  it("holds a language told before the keys in memory, and seals it when the session opens", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    sealer.lock();
    const keeper = keeperOn(kept, sealer);
    keeper.tell("ko");
    expect(kept.values.size).toBe(0);
    expect(keeper.read()).toBe("ko");
    sealer.unlock();
    keeper.keep();
    expect(kept.values.has(LANGUAGE_KEY)).toBe(true);
    expect(sealer.seals).toBe(1);
  });

  it("is read back after a sleep by a keeper with no memory, and only while a key opens it", () => {
    const kept = storage();
    const sealer = new CountingSealer();
    keeperOn(kept, sealer).tell("ko");
    const woken = keeperOn(kept, sealer);
    expect(woken.read()).toBe("ko");
    sealer.lock();
    expect(keeperOn(kept, sealer).read()).toBeUndefined();
    sealer.unlock();
    expect(keeperOn(kept, sealer).read()).toBe("ko");
    // the keys going forgets the clear text, and the sealed value stays
    woken.forget();
    expect(woken.read()).toBe("ko");
  });

  it("takes no tag that names no language, and reads nothing before an app has told it", () => {
    const kept = storage();
    const keeper = keeperOn(kept, new CountingSealer());
    expect(keeper.read()).toBeUndefined();
    expect(keeper.tell("x-private")).toBe(false);
    expect(kept.values.size).toBe(0);
  });
});

describe("what the prompt is told", () => {
  it("is the language in lab, and neither the language nor a read of it in any other mode", () => {
    expect(languageForPrompt(true, () => "ko")).toBe("ko");
    let reads = 0;
    expect(
      languageForPrompt(false, () => {
        reads += 1;
        return "ko";
      }),
    ).toBeUndefined();
    expect(reads).toBe(0);
  });
});

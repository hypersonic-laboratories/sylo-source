// The guided start's marker, its fixed words and its prompt note (client protocol, rules 284 to 296).
// biome-ignore-all lint/security/noSecrets: blocks written out, which only look random.

import { normalizeUiText } from "@sylo/protocol/client/ui";
import { describe, expect, it } from "vitest";
import { type Beat, beatMessageId, beatText, importEndOfLines, importEndOfStatus, importEndText, keptOnboarding, onboardingNote } from "./onboarding.ts";
import type { KeptValues } from "./reaction-turns.ts";

function kept(): KeptValues & { readonly values: Map<string, unknown> } {
  const values = new Map<string, unknown>();
  return { values, get: (key) => values.get(key), put: (key, value) => void values.set(key, value) };
}

/** Says every beat owed, as the host does. */
function drain(marker: ReturnType<typeof keptOnboarding>): Beat[] {
  const said: Beat[] = [];
  for (let beat = marker.next(); beat !== undefined; beat = marker.next()) {
    said.push(beat);
    marker.committed(beat, marker.mark()?.epoch ?? 1);
  }
  return said;
}

describe("the marker", () => {
  it("is none until the opening begins, then owes beats 1 to 3 and asks the email step with the third", () => {
    const marker = keptOnboarding(kept());
    expect(marker.mark()).toBeUndefined();
    expect(marker.skip("email")).toBe("no_onboarding");
    expect(marker.connected()).toBe(false);
    expect(marker.begin()).toBe(true);
    expect(marker.mark()).toEqual({ email: "open", import: "open", owed: [1, 2, 3], epoch: 1 });
    marker.committed(1, 1);
    marker.committed(2, 1);
    expect(marker.mark()?.email).toBe("open");
    marker.committed(3, 1);
    expect(marker.mark()).toEqual({ email: "asked", import: "open", owed: [], epoch: 1 });
    expect(marker.begin()).toBe(false);
  });

  it("commits only the beat that is next, so a repeat moves nothing", () => {
    const marker = keptOnboarding(kept());
    marker.begin();
    marker.committed(3, 1);
    expect(marker.mark()?.owed).toEqual([1, 2, 3]);
    marker.committed(1, 1);
    marker.committed(1, 1);
    expect(marker.mark()?.owed).toEqual([2, 3]);
  });

  it("follows an account connected while email is asked with beats 4 and 6, then asks the import step", () => {
    const marker = keptOnboarding(kept());
    marker.begin();
    expect(marker.connected()).toBe(false);
    drain(marker);
    expect(marker.connected()).toBe(true);
    expect(marker.mark()).toMatchObject({ email: "checked", import: "open", owed: [4, 6] });
    expect(marker.connected()).toBe(false);
    expect(drain(marker)).toEqual([4, 6]);
    expect(marker.mark()).toMatchObject({ email: "checked", import: "asked", owed: [] });
  });

  it("follows a skipped email step with beats 5 and 6, and a skipped import step with beat 7", () => {
    const marker = keptOnboarding(kept());
    marker.begin();
    expect(marker.skip("email")).toBe("settled");
    drain(marker);
    expect(marker.skip("import")).toBe("settled");
    expect(marker.skip("email")).toBe("done");
    expect(marker.skip("email")).toBe("settled");
    expect(drain(marker)).toEqual([5, 6]);
    expect(marker.skip("import")).toBe("done");
    expect(drain(marker)).toEqual([7]);
    expect(marker.mark()).toEqual({ email: "skipped", import: "skipped", owed: [], epoch: 1 });
    expect(marker.skip("import")).toBe("settled");
  });

  it("starts over under a new epoch, and leaves the ids of an earlier start alone", () => {
    const marker = keptOnboarding(kept());
    marker.begin();
    drain(marker);
    marker.restart();
    expect(marker.mark()).toEqual({ email: "open", import: "open", owed: [1, 2, 3], epoch: 2 });
    marker.clear();
    expect(marker.mark()).toBeUndefined();
    expect(marker.begin()).toBe(true);
    expect(marker.mark()?.epoch).toBe(3);
    expect(beatMessageId(2, 3)).toBe("onb2-3");
  });

  it("reads a value it doesn't write as no guided start", () => {
    for (const value of ["asked", ["asked", "open"], ["nope", "open", [], 1], ["open", "open", [13], 1], ["open", "open", [1], 0], ["open", "open", "x", 1]]) {
      const store = kept();
      store.values.set("onboarding", value);
      expect(keptOnboarding(store).mark()).toBeUndefined();
    }
  });

  it("holds no word: only states, beat numbers and an epoch", () => {
    const store = kept();
    const marker = keptOnboarding(store);
    marker.begin();
    drain(marker);
    marker.skip("email");
    expect(JSON.stringify(store.values.get("onboarding"))).toBe('["skipped","open",[5,6],1]');
  });
});

describe("the place step (client protocol, change opening_place)", () => {
  /** An opening that asks the place, with email and import behind it. */
  function placed(import_: "skip" | "end" = "skip") {
    const store = kept();
    const marker = keptOnboarding(store);
    marker.begin(true);
    drain(marker);
    marker.skip("email");
    drain(marker);
    if (import_ === "skip") {
      marker.skip("import");
    } else {
      marker.importStarted("run-1");
      marker.importEnded("run-1", 3, 5);
    }
    return { store, marker };
  }

  it("owes beat 10 after beat 7 and after beat 9, which then leave the plate question to the place beats", () => {
    const skipped = placed("skip");
    expect(skipped.marker.mark()).toMatchObject({ place: "open", owed: [7, 10] });
    const ended = placed("end");
    expect(ended.marker.mark()).toMatchObject({ place: "open", owed: [8, 9, 10] });
    expect(beatText(7, { name: "Maple", person: undefined, placeFollows: true })).toBe("No worries, you can do it later from Mepedia.");
    expect(beatText(9, { name: "Maple", person: undefined, placeFollows: true, brought: { run: "run-1", count: 3, read: 5 } })).not.toContain("plate");
    // without a place step the beats are as they were
    expect(beatText(7, { name: "Maple", person: undefined })).toContain("What's first on your plate?");
    expect(beatText(9, { name: "Maple", person: undefined, brought: { run: "run-1", count: 3, read: 5 } })).toContain("What's first on your plate?");
  });

  it("asks the step with beat 10, which draws the PlaceAsk card", () => {
    const { marker } = placed("skip");
    expect(drain(marker)).toEqual([7, 10]);
    expect(marker.mark()).toMatchObject({ place: "asked", owed: [] });
    expect(beatText(10, { name: "Maple", person: undefined })).toBe(
      'One more thing: where are you based? I use it for local answers, like the weather in your morning plan, places nearby and your time zone. You can also turn on notifications, so I can tell you when something needs you. Both are optional, and you can change them later in Settings.\n\n```sylo-ui\nroot = Stack([c])\nc = PlaceAsk()\n```\n\n```sylo-ui\nroot = Stack([c])\nc = PermissionAsk("notifications")\n```',
    );
  });

  it("follows a place told with beat 11 and a skipped step with beat 12, each once", () => {
    const told = placed("skip");
    expect(told.marker.placeSet()).toBe(false);
    drain(told.marker);
    expect(told.marker.placeSet()).toBe(true);
    expect(told.marker.placeSet()).toBe(false);
    expect(told.marker.skip("place")).toBe("settled");
    expect(drain(told.marker)).toEqual([11]);
    expect(told.marker.mark()?.place).toBe("set");
    const skipped = placed("skip");
    drain(skipped.marker);
    expect(skipped.marker.skip("place")).toBe("done");
    expect(skipped.marker.skip("place")).toBe("settled");
    expect(drain(skipped.marker)).toEqual([12]);
    expect(skipped.marker.mark()?.place).toBe("skipped");
    expect(beatText(11, { name: "Maple", person: undefined })).toBe(
      "Thanks! Every morning at 7:30 I'll send you a plan for your day, and through the day a short heads-up when something needs you. You can change both in Your Sylo, under Routines. What's first on your plate?",
    );
    expect(beatText(12, { name: "Maple", person: undefined })).toBe("No problem, you can tell me anytime. What's first on your plate?");
  });

  it("says beats 10 to 12 in Korean and Spanish with their card", () => {
    for (const language of ["ko", "es"]) {
      const names = { name: "Maple", person: undefined, language };
      expect(beatText(10, names)).toContain("c = PlaceAsk()");
      expect(beatText(10, names)).not.toContain("Maple");
      expect(beatText(11, names)).not.toBe(beatText(11, { name: "Maple", person: undefined }));
      expect(beatText(12, names)).not.toBe(beatText(12, { name: "Maple", person: undefined }));
    }
    // beat 7 keeps its plate question where no place step follows, and the place beats end on it
    expect(beatText(7, { name: "Maple", person: undefined, language: "ko" })).toBe("괜찮아요, 나중에 미피디아에서 해도 돼요. 가장 먼저 처리할 일이 뭐예요?");
    expect(beatText(12, { name: "Maple", person: undefined, language: "es" })).toBe(
      "Sin problema, puedes decírmelo cuando quieras. ¿Qué es lo primero en tu lista?",
    );
    expect(beatText(7, { name: "Maple", person: undefined, language: "es", placeFollows: true })).toBe(
      "No te preocupes, puedes hacerlo más tarde desde Mepedia.",
    );
  });

  it("is not owed again by a second import, and not at all where the start did not begin with it", () => {
    const { marker } = placed("end");
    drain(marker);
    marker.importEnded("run-1", 0, 0);
    expect(marker.mark()?.owed).not.toContain(10);
    const plain = keptOnboarding(kept());
    plain.begin();
    drain(plain);
    plain.skip("email");
    drain(plain);
    plain.skip("import");
    expect(plain.mark()?.place).toBeUndefined();
    expect(drain(plain)).toEqual([7]);
    expect(plain.skip("place")).toBe("settled");
    expect(plain.placeSet()).toBe(false);
  });

  it("is owed after an import that brought in no memories, with the import's card open again, and not again by the import tried once more", () => {
    const store = kept();
    const marker = keptOnboarding(store);
    marker.begin(true);
    drain(marker);
    marker.skip("email");
    drain(marker);
    marker.importStarted("run-1");
    expect(marker.importEnded("run-1", 0, 4)).toBe(true);
    expect(marker.mark()).toMatchObject({ import: "asked", place: "open", owed: [8, 9, 10] });
    expect(drain(marker)).toEqual([8, 9, 10]);
    expect(marker.mark()).toMatchObject({ import: "asked", place: "asked", owed: [] });
    expect(marker.importStarted("run-2")).toBe(true);
    expect(marker.importEnded("run-2", 3, 5)).toBe(true);
    expect(marker.mark()).toMatchObject({ import: "imported", place: "asked", owed: [8, 9] });
  });

  it("keeps the state after the import's run, and still reads a marker of four or five elements as a start with no place step", () => {
    const { store, marker } = placed("skip");
    drain(marker);
    expect(JSON.stringify(store.values.get("onboarding"))).toBe('["skipped","skipped",[],1,null,"asked"]');
    for (const old of [
      ["asked", "open", [], 3],
      ["checked", "asked", [8], 2, ["run-1", 3, 5, null]],
    ]) {
      const before = kept();
      before.values.set("onboarding", old);
      const read = keptOnboarding(before).mark();
      expect(read).toBeDefined();
      expect(read?.place).toBeUndefined();
    }
    const bad = kept();
    bad.values.set("onboarding", ["open", "open", [], 1, null, "nope"]);
    expect(keptOnboarding(bad).mark()).toBeUndefined();
    const restarted = kept();
    const second = keptOnboarding(restarted);
    second.restart(true);
    expect(second.mark()).toMatchObject({ place: "open", epoch: 1 });
  });
});

describe("the beats' words", () => {
  const names = { name: "Maple", person: undefined };

  it("are the server's fixed copy, in your Sylo's voice, with its name and the person's where known", () => {
    expect(beatText(1, names)).toBe("Nice to meet you. I'm Maple, and I'm here to take care of everything.");
    expect(beatText(1, { name: "Maple", person: "Ana" }).startsWith("Nice to meet you, Ana. I'm Maple,")).toBe(true);
    expect(beatText(2, names)).toBe(
      "The easiest way to start is to connect your email. I'll tell you about the mails that matter, like a bill that's due or a flight that changed, and keep the rest quiet.",
    );
    expect(beatText(3, names).startsWith("Don't worry, I never send anything unless you ask me to.")).toBe(true);
    expect(beatText(4, names)).toContain("Your inbox stays quiet unless something needs you");
    expect(beatText(5, names)).toBe("No problem, you can connect it anytime. Just ask me.");
    expect(beatText(7, names)).toBe("No worries, you can do it later from Mepedia. What's first on your plate?");
  });

  it("read as a chat, not a document: no semicolons or colons, the Sylo's own name, and the person's where known", () => {
    const beats: Beat[] = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const here = { name: "Maple", person: "Ana", brought: { run: "import-batch-1", count: 48 }, filedUnder: ["Work", "Travel"] };
    for (const beat of beats) {
      // the words only: a block's own marks are not prose
      const words = beatText(beat, here).split("```sylo-ui")[0] ?? "";
      expect(words, `beat ${beat}`).not.toMatch(/[;:]/);
      expect(words, `beat ${beat}`).not.toMatch(/I'm Sylo/);
    }
    expect(beatText(1, here).startsWith("Nice to meet you, Ana. I'm Maple, and I'm here to take care of everything")).toBe(true);
    expect(beatText(3, here)).not.toMatch(/only you and I|everything stays private|encrypted/);
    expect(beatText(3, here)).toContain("I never send anything unless you ask me to");
  });

  it("put a block in beats 3, 6 and 8, and in no other, as a block the loop keeps as written", () => {
    const beats: Beat[] = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const here = { ...names, brought: { run: "import-batch-1", count: 48 } };
    for (const beat of beats) {
      const text = beatText(beat, here);
      expect(text.includes("```sylo-ui"), `beat ${beat}`).toBe(beat === 3 || beat === 6 || beat === 8);
      expect(normalizeUiText(text), `beat ${beat}`).toBe(text);
    }
    expect(beatText(8, here)).toContain('c = Buttons([Button("Open in Tasks", @Open("thing:import-batch-1"))])');
    expect(beatText(3, names)).toContain('c = Connect("email")');
    expect(beatText(6, names)).toContain("c = Import()");
  });
});

describe("the prompt note", () => {
  it("is said while a card waits on the person, with where each step stands, and is silent otherwise", () => {
    expect(onboardingNote(undefined)).toBeUndefined();
    expect(onboardingNote({ email: "open", import: "open" })).toBeUndefined();
    expect(onboardingNote({ email: "skipped", import: "skipped" })).toBeUndefined();
    const note = onboardingNote({ email: "asked", import: "open" });
    expect(note).toContain("email is asked, bringing in memories is open");
    expect(note).toContain("sylo chat skip");
    expect(onboardingNote({ email: "checked", import: "asked" })).toContain("email is checked, bringing in memories is asked");
  });

  it("tells the model to show a step's card where it was asked for, and never where an older one stands on the screen", () => {
    const note = onboardingNote({ email: "asked", import: "asked" }) ?? "";
    expect(note).toContain('Connect("email")');
    expect(note).toMatch(/never point to an earlier one/);
    // it said "the cards above are still open ... it still works where it is": the model then pointed at the welcome card instead of offering one
    expect(note).not.toMatch(/\b(above|below|where it is)\b/i);
    expect(note).not.toMatch(/don't repeat a card/i);
  });
});

describe("the epoch", () => {
  it("never goes back, even when the value kept beside the marker is lost", () => {
    const store = kept();
    const marker = keptOnboarding(store);
    marker.begin();
    marker.restart();
    expect(marker.mark()?.epoch).toBe(2);
    store.values.delete("onboardingEpoch");
    marker.restart();
    expect(marker.mark()?.epoch).toBe(3);
  });

  it("is the one a beat is committed under: another start's beat moves nothing", () => {
    const marker = keptOnboarding(kept());
    marker.begin();
    marker.restart();
    marker.committed(1, 1);
    expect(marker.mark()?.owed).toEqual([1, 2, 3]);
    marker.committed(1, 2);
    expect(marker.mark()?.owed).toEqual([2, 3]);
  });
});

describe("the import's beats", () => {
  /** A start whose import card was asked. */
  function asked(): ReturnType<typeof keptOnboarding> {
    const marker = keptOnboarding(kept());
    marker.begin();
    drain(marker);
    marker.connected();
    drain(marker);
    return marker;
  }

  it("owe beat 8 when an import begins while the step is asked, and beat 9 with its count when that import ends", () => {
    const marker = asked();
    expect(marker.mark()).toMatchObject({ email: "checked", import: "asked", owed: [] });
    expect(marker.importStarted("import-b-1")).toBe(true);
    expect(marker.mark()).toMatchObject({ import: "imported", owed: [8], brought: { run: "import-b-1" } });
    // Another import, or the same one told twice, moves nothing.
    expect(marker.importStarted("import-b-2")).toBe(false);
    expect(drain(marker)).toEqual([8]);
    expect(marker.importEnded("import-b-2", 5, 5)).toBe(false);
    expect(marker.importEnded("import-b-1", 48, 50)).toBe(true);
    expect(marker.importEnded("import-b-1", 48, 50)).toBe(false);
    expect(marker.brought()).toEqual({ run: "import-b-1", count: 48, read: 50 });
    expect(marker.mark()).toMatchObject({ import: "imported" });
    expect(drain(marker)).toEqual([9]);
  });

  it("keep the source an import's end names, across a restart, so beat 9 carries it and nothing else does (E7)", () => {
    const store = kept();
    const marker = keptOnboarding(store);
    marker.begin();
    drain(marker);
    marker.skip("email");
    drain(marker);
    marker.importStarted("import-b-1");
    drain(marker);
    const source = "AAAAAAAAAAAAAAAAAAAAA1";
    expect(marker.importEnded("import-b-1", 5, 5, undefined, source)).toBe(true);
    expect(keptOnboarding(store).brought()).toEqual({ run: "import-b-1", count: 5, read: 5, source });
    // an end that names none keeps none
    const other = kept();
    const second = keptOnboarding(other);
    second.begin();
    drain(second);
    second.skip("email");
    drain(second);
    second.importStarted("import-b-2");
    second.importEnded("import-b-2", 5, 5);
    expect(keptOnboarding(other).brought()).toEqual({ run: "import-b-2", count: 5, read: 5 });
  });

  it("say an import's end from the status it is stored with, whatever the count the end counted itself", () => {
    const brought = { phase: "brought", title: "Imported your ChatGPT history", line: "23 new facts", counts: { facts: 23 } } as const;
    expect(importEndText(importEndOfStatus(brought))).toBe("All done! Your memories are in your Mepedia.");
    const repeat = { phase: "nothing_new", title: "Imported your ChatGPT history", line: "Nothing new. It was all there already." } as const;
    expect(importEndText(importEndOfStatus(repeat))).toBe("Nothing new. It was all there already.");
    // a status of an import that did not end done has no words of Sylo's own
    expect(importEndText(importEndOfStatus({ phase: "stopped", title: "Imported part of it", carryOn: true }))).toBeUndefined();
    expect(importEndText(importEndOfStatus({ phase: "failed", title: "Import didn’t finish" }))).toBe(
      "I couldn't read that just now. You can try it again from Mepedia.",
    );
  });

  it("say no number in any phase of an import's end, whatever the counts", () => {
    const phases = ["brought", "failed", "nothing_new", "in_forgotten", "already_there", "none_kept", "not_about_you"] as const;
    for (const phase of phases) {
      for (const facts of [1, 2, 25]) {
        const status = { phase, title: "Imported your ChatGPT history", line: "Nothing new. It was all there already.", counts: { facts } } as const;
        expect(importEndText(importEndOfStatus(status))).not.toMatch(/\d/u);
      }
    }
    for (const total of [1, 2, 25]) {
      expect(importEndText(importEndOfLines(total, total, false))).toBe("All done! Your memories are in your Mepedia.");
      expect(importEndText(importEndOfLines(total, total, true))).not.toMatch(/\d/u);
      expect(beatText(9, { name: undefined, person: undefined, brought: { run: "r", count: total }, filedUnder: ["Sara"] })).not.toMatch(/\d/u);
    }
  });

  it("leave the step asked when an import brought in nothing, so its card works again, and a second import can follow", () => {
    const marker = asked();
    marker.importStarted("import-b-1");
    drain(marker);
    expect(marker.importEnded("import-b-1", 0, 0)).toBe(true);
    expect(marker.mark()).toMatchObject({ import: "asked", owed: [9], brought: { run: "import-b-1", count: 0, read: 0 } });
    expect(drain(marker)).toEqual([9]);
    expect(marker.importStarted("import-b-2")).toBe(true);
    expect(marker.mark()).toMatchObject({ import: "imported", owed: [8], brought: { run: "import-b-2" } });
  });

  it("keep that an import's reading failed across a restart, with its card open to try again", () => {
    const store = kept();
    const marker = keptOnboarding(store);
    marker.begin();
    drain(marker);
    marker.skip("email");
    drain(marker);
    marker.importStarted("import-b-1");
    drain(marker);
    expect(marker.importEnded("import-b-1", 0, 0, true)).toBe(true);
    expect(keptOnboarding(store).mark()).toMatchObject({ import: "asked", owed: [9], brought: { run: "import-b-1", count: 0, read: 0, failed: true } });
    marker.importStarted("import-b-2");
    marker.importEnded("import-b-2", 0, 0);
    expect(keptOnboarding(store).brought()).toEqual({ run: "import-b-2", count: 0, read: 0 });
  });

  it("keep that an import was stopped before it finished its first part across a restart, and read a marker written before that as it was", () => {
    const store = kept();
    const marker = keptOnboarding(store);
    marker.begin();
    drain(marker);
    marker.skip("email");
    drain(marker);
    marker.importStarted("import-b-1");
    drain(marker);
    expect(marker.importEnded("import-b-1", 0, 0, false, undefined, true)).toBe(true);
    expect(keptOnboarding(store).mark()).toMatchObject({ import: "asked", owed: [9], brought: { run: "import-b-1", count: 0, read: 0, stopped: true } });
    // a failure is a failure, whatever else is said of it
    marker.importStarted("import-b-2");
    marker.importEnded("import-b-2", 0, 0, true, undefined, true);
    expect(keptOnboarding(store).brought()).toEqual({ run: "import-b-2", count: 0, read: 0, failed: true });
    // a marker kept before the flag reads as it did
    const before = kept();
    before.values.set("onboarding", ["checked", "asked", [9], 1, ["import-b-3", 0, 0, null]]);
    expect(keptOnboarding(before).brought()).toEqual({ run: "import-b-3", count: 0, read: 0 });
  });

  it("say an import's beats under ids of that import, so a second import's are new messages and a restart repeats the same one's", () => {
    expect(beatMessageId(1, 8, "import-b-1")).toBe(beatMessageId(1, 8, "import-b-1"));
    expect(beatMessageId(1, 8, "import-b-2")).not.toBe(beatMessageId(1, 8, "import-b-1"));
    expect(beatMessageId(1, 9, "import-b-2")).not.toBe(beatMessageId(1, 9, "import-b-1"));
    expect(beatMessageId(1, 9, "import-b-1")).not.toBe(beatMessageId(1, 8, "import-b-1"));
    // the other beats are said once a start, and keep the ids they had
    expect(beatMessageId(1, 6, "import-b-1")).toBe("onb1-6");
    // a message's id is at most 64 letters, digits, - and _ (client protocol), whatever the run's id
    for (const run of ["import-b-1", `import-${"x".repeat(64)}`, "import-ü:/"]) {
      expect(beatMessageId(2, 9, run)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    }
  });

  it("owe nothing when the card was skipped or never asked", () => {
    const skipped = asked();
    skipped.skip("import");
    expect(skipped.importStarted("import-b-1")).toBe(false);
    const fresh = keptOnboarding(kept());
    expect(fresh.importStarted("import-b-1")).toBe(false);
    fresh.begin();
    expect(fresh.importStarted("import-b-1")).toBe(false);
    expect(fresh.importEnded("import-b-1", 1, 1)).toBe(false);
  });

  it("are kept across a restart, and a marker from before them reads as it did", () => {
    const store = kept();
    const marker = keptOnboarding(store);
    marker.begin();
    drain(marker);
    marker.connected();
    drain(marker);
    marker.importStarted("import-b-1");
    marker.importEnded("import-b-1", 3, 3);
    const again = keptOnboarding(store);
    expect(again.mark()).toMatchObject({ import: "imported", owed: [8, 9], brought: { run: "import-b-1", count: 3, read: 3 } });
    store.values.set("onboarding", ["asked", "open", [], 2]);
    expect(keptOnboarding(store).mark()).toEqual({ email: "asked", import: "open", owed: [], epoch: 2 });
  });

  it("say the names it filed under, written plain, and no count", () => {
    const here = { name: undefined, person: undefined, brought: { run: "import-b-1", count: 48 } };
    expect(beatText(9, here)).toBe("All done! Your memories are in your Mepedia. What's first on your plate?");
    expect(beatText(9, { ...here, brought: { run: "import-b-1", count: 1 } })).toBe("All done! Your memories are in your Mepedia. What's first on your plate?");
    // nothing new, said as what happened (the words every import's ending has, `importEndText`), then the question every beat ends on
    const already = beatText(9, { ...here, brought: { run: "import-b-1", count: 0, read: 4 } });
    expect(already).toBe("Everything in that was in your Mepedia already, so there was nothing new to add. What's first on your plate?");
    const none = beatText(9, { ...here, brought: { run: "import-b-1", count: 0, read: 0 } });
    expect(none).toBe("I couldn't find anything about you in that, so nothing was added to your Mepedia. What's first on your plate?");
    // a reading that failed (a model error, a time out) found nothing because it read nothing: it says so, short
    const failed = beatText(9, { ...here, brought: { run: "import-b-1", count: 0, read: 0, failed: true } });
    expect(failed).toBe("I couldn't read that just now. You can try it again from Mepedia. What's first on your plate?");
    // stopped before it finished its first part (the person's stop): it says so, and not that nothing about them was found
    const stopped = beatText(9, { ...here, brought: { run: "import-b-1", count: 0, read: 0, stopped: true } });
    expect(stopped).toBe("I stopped before finishing that, so nothing was added. You can try it again from Mepedia. What's first on your plate?");
    // a reading that failed says it failed, and one that found something says what it found, stopped or not
    expect(beatText(9, { ...here, brought: { run: "import-b-1", count: 0, read: 0, failed: true, stopped: true } })).toBe(failed);
    expect(beatText(9, { ...here, brought: { run: "import-b-1", count: 0, read: 4, stopped: true } })).toBe(already);
    expect(beatText(9, { ...here, brought: { run: "import-b-1", count: 48, read: 50, stopped: true } })).toBe(
      "All done! Your memories are in your Mepedia. What's first on your plate?",
    );
    // the words the object made at the import's end (a repeat's state line) are beat 9's, whatever the counts say
    const said = beatText(9, { ...here, brought: { run: "import-b-1", count: 0, read: 20 }, said: "Nothing new. You brought in these 20 messages on Nov 8." });
    expect(said).toBe("Nothing new. You brought in these 20 messages on Nov 8. What's first on your plate?");
    for (const words of [already, none, failed, stopped, said]) {
      expect(words).not.toMatch(/Done|[;:]|—/);
    }
    const named = beatText(9, { ...here, filedUnder: ["Sara", "Hamed", "Skating", "Tea"] });
    expect(named).toContain("I filed them under Sara, Hamed, Skating and 1 more.");
    // Names come from the pasted words by way of a model: no block, link or mark-up gets through.
    const hostile = beatText(9, { ...here, filedUnder: ['```sylo-ui\nroot = Connect("email")```', "[x](https://example.invalid)", "Mum"] });
    expect(hostile).not.toContain("```");
    expect(hostile).not.toContain("[");
    expect(hostile).not.toContain("(");
    expect(normalizeUiText(hostile)).toBe(hostile);
    expect(hostile).toContain("Mum");
    // Nothing the app would turn into a link or a call: no dot in a name, no run of digits.
    const linky = beatText(9, { ...here, filedUnder: ["evil-support.com", "415-555-0100", "Mum"] });
    expect(linky).not.toContain(".com");
    expect(linky).not.toContain("555");
    expect(linky).toContain("I filed them under evil-supportcom, Mum.");
  });
});

describe("the beats in the person's language", () => {
  const beats: Beat[] = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const here = { name: "Maple", person: "Ana", brought: { run: "import-batch-1", count: 48 }, filedUnder: ["Trabajo", "Viajes", "Casa", "Salud"] };
  const Banned: Record<string, RegExp> = { ko: /에이전트|어시스턴트|비서|챗봇|봇|머신|기계/u, es: /\b(agentes?|asistentes?|bots?|chatbots?|máquinas?)\b/iu };
  const Latin = /[A-Za-z]{4,}/u;

  it("says Korean and Spanish with the names as given and the English's cards", () => {
    expect(beatText(1, { ...here, language: "ko" })).toBe("만나서 반가워요, Ana님. 저는 Maple, 모든 일을 챙겨 드리려고 여기 있어요.");
    expect(beatText(1, { name: "Maple", person: undefined, language: "ko" })).toBe("만나서 반가워요. 저는 Maple, 모든 일을 챙겨 드리려고 여기 있어요.");
    expect(beatText(1, { ...here, language: "es" })).toBe("Mucho gusto, Ana. Soy Maple y estoy aquí para ocuparme de todo.");
    expect(beatText(1, { name: undefined, person: undefined, language: "es" })).toBe("Mucho gusto. Soy Sylo y estoy aquí para ocuparme de todo.");
    expect(beatText(1, { name: undefined, person: undefined, language: "ko" })).toContain("저는 사일로,");
    for (const language of ["ko", "es"]) {
      expect(beatText(3, { ...here, language })).toContain('c = Connect("email")');
      expect(beatText(6, { ...here, language })).toContain("c = Import()");
      expect(beatText(8, { ...here, language })).toContain('@Open("thing:import-batch-1")');
      expect(beatText(8, { ...here, language })).not.toContain("Open in Tasks");
    }
    expect(beatText(8, { ...here, language: "es" })).toContain('Button("Abrir en Tareas"');
    expect(beatText(8, { ...here, language: "ko" })).toContain('Button("할 일에서 열기"');
  });

  it("holds every beat in the language: no English words in the prose, no banned word, blocks as the loop keeps them", () => {
    for (const language of ["ko", "es"]) {
      for (const beat of beats) {
        const text = beatText(beat, { ...here, language });
        const prose = text.split("```sylo-ui")[0] ?? "";
        expect(prose, `${language} ${beat}`).not.toMatch(Banned[language] ?? /$^/u);
        expect(prose, `${language} ${beat}`).not.toMatch(/[;]|—/u);
        expect(prose.replace(/Maple|Ana|Mepedia|Sylo|Trabajo|Viajes|Casa/gu, ""), `${language} ${beat}`).not.toMatch(
          language === "ko" ? Latin : /\b(the|and|your|you)\b/u,
        );
        expect(normalizeUiText(text), `${language} ${beat}`).toBe(text);
      }
    }
  });

  it("says the import's end and the names it filed under in the language, and nothing new in English", () => {
    expect(beatText(9, { ...here, language: "es" })).toBe(
      "¡Listo! Tus recuerdos ya están en tu Mepedia. Los archivé en Trabajo, Viajes, Casa y 1 más. ¿Qué es lo primero en tu lista?",
    );
    expect(beatText(9, { ...here, language: "ko" })).toContain("외 1개 주제로 정리해 뒀어요. 가장 먼저 처리할 일이 뭐예요?");
    expect(importEndText({ phase: "failed" }, "ko")).toBe("방금은 읽을 수 없었어요. 미피디아에서 다시 시도해 볼 수 있어요.");
    expect(importEndText({ phase: "nothing_new", line: "Nothing new." }, "es")).toBe("Nothing new.");
    expect(importEndText({ phase: "stopped" }, "es")).toBeUndefined();
  });

  it("says an import stopped before it finished its first part in the language, and leaves every other end's words as they were", () => {
    const unread = { run: "import-batch-1", count: 0, read: 0, stopped: true } as const;
    expect(beatText(9, { ...here, brought: unread, language: "es" })).toBe(
      "Me detuve antes de terminar eso, así que no se agregó nada. Puedes intentarlo de nuevo desde Mepedia. ¿Qué es lo primero en tu lista?",
    );
    expect(beatText(9, { ...here, brought: unread, language: "ko" })).toBe(
      "다 읽기 전에 멈춰서 추가된 건 없어요. 미피디아에서 다시 시도해 볼 수 있어요. 가장 먼저 처리할 일이 뭐예요?",
    );
    for (const language of ["es", "ko"]) {
      const none = beatText(9, { ...here, brought: { run: "import-batch-1", count: 0, read: 0 }, language });
      expect(none).toContain(importEndText({ phase: "not_about_you" }, language));
      const failed = beatText(9, { ...here, brought: { ...unread, failed: true }, language });
      expect(failed).toContain(importEndText({ phase: "failed" }, language));
      const stopped = beatText(9, { ...here, brought: unread, language });
      expect(stopped).not.toBe(none);
      expect(stopped).not.toMatch(Banned[language] ?? /$^/u);
      expect(stopped).not.toMatch(/[;]|—/u);
      expect(normalizeUiText(stopped)).toBe(stopped);
      // no import's own end message says it: a stopped import has none (the record has Carry on)
      expect(importEndText({ phase: "stopped" }, language)).toBeUndefined();
    }
    // a language with no words says it in English
    expect(beatText(9, { ...here, brought: unread, language: "fr" })).toBe(beatText(9, { ...here, brought: unread }));
  });

  it("stays English for English, for a language with no words, and for none", () => {
    for (const language of [undefined, "en", "fr", ""]) {
      for (const beat of beats) {
        expect(beatText(beat, { ...here, language }), `${language} ${beat}`).toBe(beatText(beat, here));
      }
      expect(importEndText({ phase: "brought" }, language)).toBe("All done! Your memories are in your Mepedia.");
    }
    expect(beatText(1, { name: undefined, person: undefined, language: "fr" })).toBe("Nice to meet you. I'm Sylo, and I'm here to take care of everything.");
  });
});

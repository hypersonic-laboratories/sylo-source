import { describe, expect, it } from "vitest";
import { COPY_PHASE_MS, type CopyPhase, copiedWord, copyLabel, copyName, copyRoom, createCopier, tapToCopyWord } from "./copy-feedback.ts";
import { page } from "./fake-web-page.ts";
import { writeTextOnWeb } from "./web-clipboard.ts";

/** A copier whose clock the test holds, and whose screen is a list of what it showed. */
function bench(write: (text: string) => Promise<boolean>) {
  const shown: CopyPhase[] = [];
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const copier = createCopier({
    write,
    show: (phase) => void shown.push(phase),
    later: (run, ms) => {
      const timer = { run, ms, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  });
  const tick = () => {
    for (const timer of timers) {
      if (timer.live) {
        timer.live = false;
        timer.run();
      }
    }
  };
  return { copier, shown, timers, tick };
}

describe("a Copy button says Copied only over a write that landed", () => {
  it("shows Copied for a write the device took, then goes back to Copy", async () => {
    const { copier, shown, timers, tick } = bench(async () => true);
    expect(await copier.copy("hello")).toBe(true);
    expect(shown).toEqual(["copied"]);
    expect(timers[0]?.ms).toBe(COPY_PHASE_MS.copied);
    tick();
    expect(shown).toEqual(["copied", "idle"]);
  });

  it("shows Tap to copy, never Copied, for a write the device refused, and waits for a tap", async () => {
    const { copier, shown, timers } = bench(async () => false);
    expect(await copier.copy("hello")).toBe(false);
    expect(shown).toEqual(["refused"]);
    expect(timers[0]?.ms).toBe(COPY_PHASE_MS.refused);
    expect(COPY_PHASE_MS.refused).toBeGreaterThan(COPY_PHASE_MS.copied);
  });

  it("counts a write that throws as refused", async () => {
    const { copier, shown } = bench(() => Promise.reject(new Error("NotAllowedError")));
    expect(await copier.copy("hello")).toBe(false);
    expect(shown).toEqual(["refused"]);
  });

  it("starts the write inside the tap: nothing is awaited before it", () => {
    const calls: string[] = [];
    const { copier } = bench(async (text) => {
      calls.push(text);
      return true;
    });
    void copier.copy("hello");
    expect(calls).toEqual(["hello"]);
  });

  it("writes again on the next tap after a refusal, and Copied then follows", async () => {
    const web = page({ api: "needs-tap", copy: "refuses" });
    const { copier, shown } = bench((text) => writeTextOnWeb(text, web.env));
    await copier.copy("code");
    expect(shown).toEqual(["refused"]);
    expect(web.state.clipboard).toBe("");
    web.state.tapping = true;
    await copier.copy("code");
    web.state.tapping = false;
    expect(web.state.clipboard).toBe("code");
    expect(shown).toEqual(["refused", "copied"]);
  });

  it("a browser that refuses the async write but takes the selection copy still says Copied, truthfully", async () => {
    const web = page({ api: "refuses", copy: "takes" });
    const { copier, shown } = bench((text) => writeTextOnWeb(text, web.env));
    await copier.copy("code");
    expect(shown).toEqual(["copied"]);
    expect(web.state.selected).toBe("code");
  });

  it("shows nothing once stopped, and leaves no timer", async () => {
    let finish: (landed: boolean) => void = () => undefined;
    const { copier, shown, timers } = bench(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const pending = copier.copy("hello");
    copier.stop();
    finish(true);
    await pending;
    expect(shown).toEqual([]);
    expect(timers).toEqual([]);
  });

  it("a later tap replaces the one before it", async () => {
    const answers = [true, false];
    const { copier, shown, timers } = bench(async () => answers.shift() ?? false);
    await copier.copy("a");
    await copier.copy("b");
    expect(shown).toEqual(["copied", "refused"]);
    expect(timers.filter((timer) => timer.live)).toHaveLength(1);
  });

  it("words the label from the phase", () => {
    expect(copyLabel("idle", "Copy command")).toBe("Copy command");
    expect(copyLabel("copied", "Copy command")).toBe(copiedWord());
    expect(copyLabel("refused", "Copy command")).toBe(tapToCopyWord());
    expect([copiedWord(), tapToCopyWord()].join(" ")).not.toMatch(/—|agent|assistant|bot/i);
  });
});

describe("a copy is said to a screen reader, and the button's name follows its word", () => {
  it("says Copied for a write that landed and Tap to copy for a refused one, once each, through its say port", async () => {
    const said: string[] = [];
    const make = (landed: boolean) => createCopier({ write: async () => landed, show: () => {}, say: (words) => void said.push(words), later: () => () => {} });
    await make(false).copy("hello");
    expect(said).toEqual([tapToCopyWord()]);
    await make(true).copy("hello");
    expect(said).toEqual([tapToCopyWord(), copiedWord()]);
    await make(false).copy("hello");
    expect(said).toEqual([tapToCopyWord(), copiedWord(), tapToCopyWord()]);
  });

  it("says nothing for a copy that was overtaken by a newer tap (only the newer one is said)", async () => {
    const said: string[] = [];
    let release: (landed: boolean) => void = () => {};
    const copier = createCopier({
      write: (text) => (text === "first" ? new Promise<boolean>((done) => (release = done)) : Promise.resolve(true)),
      show: () => {},
      say: (words) => void said.push(words),
      later: () => () => {},
    });
    const first = copier.copy("first");
    await copier.copy("second");
    release(false);
    await first;
    expect(said).toEqual([copiedWord()]);
  });

  it("holds the slot for every word the button may show", () => {
    expect(copyRoom("Copy")).toEqual(["Copy", copiedWord(), tapToCopyWord()]);
  });

  it("names the button for the word it shows", () => {
    expect(copyName("idle", "number")).toBe("Copy number");
    expect(copyName("copied", "number")).toBe("Copied number");
    expect(copyName("refused", "number")).toBe("Tap to copy number");
    expect(copyName("refused", "the example.com code")).toBe("Tap to copy the example.com code");
    // the name always holds the word the button draws (label in name)
    for (const phase of ["idle", "copied", "refused"] as const) {
      expect(copyName(phase, "number").toLowerCase()).toContain(copyLabel(phase, "Copy").toLowerCase());
    }
  });
});

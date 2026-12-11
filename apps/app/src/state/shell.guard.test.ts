// Where the shell's snapshot (core/cache/shell-snapshot.ts) is wired, read from the source: the order the session settles whose it is, what it deletes at
// sign-out, and that only live state is ever handed to the writer. A refactor that moves one of these breaks a test here instead of the first frame.
import { describe, expect, test } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string | URL, encoding: "utf8"): string };
const read = (relative: string) => fs.readFileSync(new URL(relative, import.meta.url), "utf8");

describe("the shell snapshot's wiring", () => {
  test("the session settles whose it is before it publishes the kept sign-in, so the first frame of the bar is that account's", () => {
    const bridge = read("../session/owner.ts");
    const kept = bridge.indexOf("readKept(store, { isCompanion })");
    const adopt = bridge.indexOf("shell.adopt(shellOwnerOf(kept.credential))", kept);
    const publish = bridge.indexOf("o.loadKept(kept)", kept);
    expect(kept).toBeGreaterThan(0);
    expect(adopt).toBeGreaterThan(kept);
    expect(publish).toBeGreaterThan(adopt);
    // a read that failed outright is a launch with no sign-in
    expect(bridge.indexOf("shell.adopt(undefined)", kept)).toBeGreaterThan(publish);
    // and a sign-in on this device settles it before it is published too
    const signIn = bridge.indexOf("readonly signIn = (credential: Credential)");
    const adoptIn = bridge.indexOf("shell.adopt(shellOwnerOf(credential))", signIn);
    expect(adoptIn).toBeGreaterThan(signIn);
    expect(adoptIn).toBeLessThan(bridge.indexOf("this.#adopt({ profile", signIn));
  });

  test("the routes are held until that read has ended", () => {
    expect(read("../app/_layout.tsx")).toContain('sessionPhase(s) === "loading"');
  });

  test("signing out deletes it", () => {
    expect(read("../auth/endSession.ts")).toContain("shell.adopt(undefined)");
  });

  test("every cache wipe deletes it", () => {
    expect(read("./shell.ts")).toContain("onCacheWipe(() => shell.forget())");
    const cache = read("../core/cache/cache.ts");
    const wipe = cache.indexOf("if (wipe) {");
    expect(cache.indexOf("wipeListeners", wipe)).toBeGreaterThan(wipe);
  });

  test("only the live record and the live badges are handed to the writer", () => {
    const facts = read("../nav/sylonav/shell-facts.ts");
    expect(facts).toContain("if (record.live)");
    expect(facts).toContain("if (synced)");
    expect(facts).toContain("shell.keepApps(record.entries)");
    expect(facts).toContain("shell.keepBadges(lasting)");
    expect(facts).not.toMatch(/keep(Apps|Badges)\([^)]*(kept|shown)/);
  });

  test("a person whose Sylo keeps no record of the bar has their badges kept too: the keeper hands the writer `null` once the sync read none", () => {
    const facts = read("../nav/sylonav/shell-facts.ts");
    expect(facts).toContain("else if (record.empty)");
    expect(facts).toContain("shell.keepApps(null)");
    expect(read("../apps/record.ts")).toContain("const empty = keeps && arrived && view?.apps === undefined && !syncHeld");
  });

  test("the badges hand over once, when the chat has drawn the sync: the run book's hasSynced alone is not enough", () => {
    const facts = read("../nav/sylonav/shell-facts.ts");
    expect(facts).toContain("useChat((s) => s.drewSynced)");
    expect(facts).toContain("if (synced && drawn)");
    // the draw says so only for a snapshot whose first sync had come in, never for a restored chat's
    expect(read("../features/chat/link.ts")).toContain("useChat.setState({ drewSynced: snapshot.hasSynced })");
  });

  test("the badge's digit is set in the system's face, which is there on the first frame, not in Inter, which is not (a circle with no digit until it loads)", () => {
    const css = read("../nav/sylonav/navCss.web.ts");
    expect(css).toMatch(/px \$\{BADGE_FACE\}/);
    expect(css).not.toContain("label.fontFamily");
  });

  test("the record's writers still refuse before the sync, whatever the first frame drew", () => {
    const record = read("../apps/places.ts");
    expect(record).toContain('return synced ? "session" : "refused"');
  });
});

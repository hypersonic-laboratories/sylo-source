// A session another program still runs is one session and one row: there is no copy of it and no "Continue here" that makes one. Once it stopped there it carries on in
// place with no tap, under the same key (the client protocol, rule 844), and the screens only ever draw the session itself.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { createFixture } from "./fixture";
import { useMarks } from "./marks";
import { forgetStartKey, resetCode, useCode } from "./store";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (name: string) => fs.readFileSync(filePathOf(new URL(`./${name}`, import.meta.url)), "utf8");

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const RUNNING = uuid(3);
const STOPS = uuid(72);

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  useMarks.getState().clear();
  resetCode();
  forgetStartKey();
  vi.useRealTimers();
});

async function opened(key: string, options: Parameters<typeof createFixture>[1] = {}) {
  const host = createFixture("states", { hold: true, ...options });
  useCode.getState().attach(host);
  useCode.getState().open(key);
  await vi.advanceTimersByTimeAsync(20);
  return host;
}

const listed = () => useCode.getState().snapshot.sessions;
const find = (key: string) => listed().find((s) => s.key === key);

describe("a session another program runs", () => {
  it("stays one row, marked as running elsewhere, with no copy row beside it and no copy to make", async () => {
    await opened(RUNNING);
    expect(find(RUNNING)?.elsewhere).toBeDefined();
    expect(listed().filter((s) => s.key === RUNNING || s.resumes === RUNNING)).toHaveLength(1);
    expect(listed().some((s) => s.continued !== undefined || s.key.startsWith("copy:"))).toBe(false);
    expect(useCode.getState()).not.toHaveProperty("continueHere");
    expect(useCode.getState()).not.toHaveProperty("resolveCopy");
  });

  it("is not put away to make room for a second session of the same conversation", async () => {
    await opened(RUNNING);
    expect(useMarks.getState().marks[RUNNING]?.archived).toBeUndefined();
  });

  it("carries on in place, under its own key, once it stopped where it ran", async () => {
    await opened(STOPS, { hold: false });
    expect(find(STOPS)?.elsewhere).toBeDefined();
    // the fixture's session stops there after a moment
    await vi.advanceTimersByTimeAsync(3000);
    expect(find(STOPS)?.elsewhere).toBeUndefined();
    expect(listed().filter((s) => s.key === STOPS)).toHaveLength(1);
    expect(useCode.getState().openKey).toBe(STOPS);
  });
});

describe("what is put on screen", () => {
  it("is only ever the session itself: no screen, store or mark knows of a copy of one", () => {
    for (const file of ["CodeScreen.tsx", "CodeApp.tsx", "CodeComposer.tsx", "useSessionMenu.tsx", "marks.ts", "store.ts"]) {
      expect(read(file), file).not.toMatch(/isCopyKey|useCopies|continueHere|resolveCopy|handDraft|withCopies/);
    }
  });
});

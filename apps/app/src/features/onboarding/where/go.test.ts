// A move to this computer begun from Pod once the walk is over: its setup pages open for it, and its end leads back to the app, never on
// along the walk (the egg, a step pointer moved for someone who finished it).
import { beforeEach, describe, expect, test, vi } from "vitest";

const replaced: string[] = [];
const walked: string[] = [];
let kept: unknown = { where: "cloud" };

vi.mock("expo-router", () => ({
  router: { replace: (to: string) => void replaced.push(to), push: (to: string) => void replaced.push(`push ${to}`), canGoBack: () => false },
}));
vi.mock("@/features/chrome/here", () => ({ CHROME_HERE: false }));
vi.mock("@/features/hands/store", () => ({ answerFirstRun: () => {}, HANDS_HERE: true, useHands: { getState: () => ({ state: undefined }) } }));
vi.mock("@/state/onboarding", () => ({
  // the person finished the walk: the app opens on Chat
  entryRoute: ({ onboarded }: { onboarded: boolean }) => (onboarded ? "/chat" : "/arrival"),
  leftWhere: () => {
    walked.push("where");
    return "egg";
  },
  STEP_ROUTE: { egg: "/egg" },
  setWhere: (record: unknown) => {
    kept = record;
  },
  useOnboarding: { getState: () => ({ where: kept, onboarded: true, consentedAt: 1 }) },
  // a PC's desktop window that can hold your Sylo: it asks for no permissions
  WHERE_CONTEXT: { holdsHere: true, computer: true, permissions: false },
}));

const MOVE_HERE = { on: "this", setUpAt: null, joined: null, allowed: false, keptOn: false } as const;

async function freshGo() {
  vi.resetModules();
  return await import("./go.ts");
}

beforeEach(() => {
  replaced.length = 0;
  walked.length = 0;
  kept = { where: "cloud" };
});

describe("a move begun from Pod", () => {
  test("opens the setup on this computer, for the move rather than the walk", async () => {
    const go = await freshGo();
    expect(go.movingFromSettings()).toBe(false);
    expect(go.moveFromSettings(MOVE_HERE)).toBe("/where/keep-on");
    expect(go.movingFromSettings()).toBe(true);
    expect(kept).toEqual({ where: "computer", ...MOVE_HERE });
  });

  test("ends back in the app once moved in, without walking on", async () => {
    const go = await freshGo();
    go.moveFromSettings(MOVE_HERE);
    go.settle();
    expect(replaced).toEqual(["/chat"]);
    expect(walked).toEqual([]);
    expect(go.movingFromSettings()).toBe(false);
  });

  test("ends back in the app when the person keeps it in the cloud after a failed move", async () => {
    const go = await freshGo();
    go.moveFromSettings(MOVE_HERE);
    go.toCloud();
    expect(kept).toEqual({ where: "cloud" });
    expect(replaced).toEqual(["/chat"]);
    expect(walked).toEqual([]);
  });
});

describe("the walk's own setup", () => {
  test("still goes on to the egg once settled", async () => {
    const go = await freshGo();
    go.settle();
    expect(walked).toEqual(["where"]);
    expect(replaced).toEqual(["/egg"]);
  });
});

describe("one press, one move", () => {
  test("a second press within the guard is dropped, and the next one after it goes", async () => {
    const go = await freshGo();
    expect(go.mayMove(1000)).toBe(true);
    expect(go.mayMove(1500)).toBe(false);
    expect(go.mayMove(1801)).toBe(true);
  });

  test("a double press settles once: the egg is opened once", async () => {
    const go = await freshGo();
    go.settle();
    go.settle();
    expect(replaced).toEqual(["/egg"]);
  });

  test("the page going on by itself is never held back as a second press", async () => {
    const go = await freshGo();
    go.settle();
    go.settleNow();
    expect(replaced).toEqual(["/egg", "/egg"]);
  });
});

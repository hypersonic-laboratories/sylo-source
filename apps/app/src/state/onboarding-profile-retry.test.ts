// The whole path of a name and look change made after your Sylo already holds a profile: state/onboarding.ts hands it to auth/profile.ts, which
// sends it once typing stops (600 ms, from a timer). When that send throws, the timer is nobody's to catch it: the change is kept as unsent and made
// again at the next thing the session does, and the failure goes to the error tracker once however many times it is retried. Nothing here is stood in
// but the disk, the build's flags and the tracker's SDK; the store, the send, the session and the report are the app's own.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => new Map<string, string>());
vi.mock("./storage", async () => {
  const { createJSONStorage } = await import("zustand/middleware");
  return {
    zustandStorage: createJSONStorage(() => ({
      getItem: (k: string) => disk.get(k) ?? null,
      setItem: (k: string, v: string) => void disk.set(k, v),
      removeItem: (k: string) => void disk.delete(k),
    })),
  };
});

vi.mock("@/api/config", () => ({ MOCK: false }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

const sentry = vi.hoisted(() => ({ captured: [] as [unknown, unknown][] }));
vi.mock("@/core/errors/client.ts", () => ({
  init: (): void => undefined,
  captureException: (error: unknown, hint: unknown): string => {
    sentry.captured.push([error, hint]);
    return "a".repeat(32);
  },
}));

import { PRODUCTION_GLITCHTIP_HOST } from "@/core/errors/options";
import { startErrorReporting } from "@/core/errors/reporting";
import { useSession } from "@/session/session";
import { useOnboarding } from "./onboarding";

/** The session's `meet`, which takes the change from the send: it fails this many times, then takes it. */
const meets = { calls: [] as string[], failing: 0 };
const meet = (profile: { name: string }) => {
  meets.calls.push(profile.name);
  if (meets.failing > 0) {
    meets.failing -= 1;
    throw new TypeError("a look the send cannot read");
  }
};

const unhandled: unknown[] = [];
process.on("unhandledRejection", (reason: unknown) => void unhandled.push(reason));

beforeAll(async () => {
  expect(startErrorReporting(`https://testkey@${PRODUCTION_GLITCHTIP_HOST}/7`, "staging", "abc1234")).toBe("on");
  // the send's module (and the report's) is loaded by the store when it is needed; have them in memory so the timers below are the only thing waited on
  await import("../auth/profile");
  await import("../core/errors/profile-report");
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  Object.assign(meets, { calls: [], failing: 0 });
  sentry.captured.length = 0;
  unhandled.length = 0;
  useSession.setState({ credential: {} as never, profile: { name: "Pip", character: "hedgehog", isHeld: true }, meet });
});
afterEach(() => vi.useRealTimers());

describe("a debounced name and look send that throws", () => {
  it("is made again at the next thing the session does, and reported once however often it is retried", async () => {
    meets.failing = 2;
    useOnboarding.setState({ onboarded: true, agentName: "Rook" });
    // typing has not stopped: nothing is sent yet
    await vi.advanceTimersByTimeAsync(599);
    expect(meets.calls).toEqual([]);

    // it stops, and the send throws from the timer
    await vi.advanceTimersByTimeAsync(1);
    expect(meets.calls).toEqual(["Rook"]);
    await vi.dynamicImportSettled();
    expect(sentry.captured).toHaveLength(1);

    // the session does something: the same change is sent again, and throws again
    useSession.setState({});
    await vi.advanceTimersByTimeAsync(600);
    expect(meets.calls).toEqual(["Rook", "Rook"]);
    await vi.dynamicImportSettled();
    // the same failure a second time says nothing more
    expect(sentry.captured).toHaveLength(1);
    const [error, hint] = sentry.captured[0] ?? [];
    expect(hint).toMatchObject({ tags: { component: "app", site: "profile.send", platform: "ios" } });
    expect(error).toMatchObject({ name: "TypeError", message: "" });

    // and once more, which gets through
    useSession.setState({});
    await vi.advanceTimersByTimeAsync(600);
    expect(meets.calls).toEqual(["Rook", "Rook", "Rook"]);

    // it is taken: the session doing more sends nothing
    useSession.setState({});
    await vi.advanceTimersByTimeAsync(600);
    expect(meets.calls).toHaveLength(3);
    expect(sentry.captured).toHaveLength(1);
    expect(unhandled).toEqual([]);
  });
});

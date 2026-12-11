// The web's sign-in walk comes as a chunk of its own, and a slow line is not a broken one: the walk waits for it (blank, as before the routes start) and draws the
// moment it arrives, however late. Only a load that fails (a script error, the page answered for a file a deploy took away) or a minute of no answer at all is an
// error; a preload that went wrong earlier (Log out asks for the walk as it opens) leaves nothing behind for the sign-out after it.
import { type ComponentType, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../fx/test-hook-root";

vi.mock("react-native", () => ({ StyleSheet: { create: <T>(styles: T) => styles }, View: "View", Platform: { OS: "web" }, useColorScheme: () => "light" }));
vi.mock("../core/ui/button.tsx", () => ({ Button: "Button" }));
vi.mock("../core/ui/text.tsx", () => ({ Text: "Text" }));
vi.mock("../core/errors/reporting.ts", () => ({ reportError: () => undefined }));

const reload = vi.fn();
/** How each import of the walk's table answers, in order: after `ms` (a fake-timer wait), with the table, a load error, or never. */
let answers: ("never" | "error" | number)[] = [];
let asks = 0;
const drawn: string[] = [];

function SignIn() {
  drawn.push("sign-in");
  return null;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  reload.mockClear();
  vi.stubGlobal("location", { reload, pathname: "/" });
  vi.stubGlobal("document", {});
  drawn.length = 0;
  asks = 0;
  vi.doMock("./walk", () => {
    const answer = answers[asks] ?? 0;
    asks += 1;
    if (answer === "never") return new Promise(() => undefined);
    if (answer === "error") throw new Error("Loading chunk /_expo/static/js/web/walk-0.js failed.");
    return new Promise((resolve) => setTimeout(() => resolve({ WALK_SCREENS: { "(onboarding)/sign-in": () => SignIn } }), answer));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock("./walk");
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** Lets promises and React's own scheduling run between fake-timer steps. */
async function settle(root: { flush(): void }): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise<void>((resolve) => setImmediate(() => resolve()));
    root.flush();
  }
}

async function advance(root: { flush(): void }, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await settle(root);
}

/** The walk's sign-in route drawn under the app's boundary, as the root layout draws every route. */
async function drawSignIn() {
  const { ErrorBoundary } = await import("../core/errors/boundary.tsx");
  const { walkScreen } = await import("./walk-screen.web");
  const caught: { again?: () => void; shown: number } = { shown: 0 };
  const Route = walkScreen("(onboarding)/sign-in") as ComponentType<object>;
  const root = hookRoot();
  root.render(
    createElement(ErrorBoundary as unknown as ComponentType<{ children: ReactNode; fallback: (retry: () => void) => ReactNode }>, {
      fallback: (retry) => {
        caught.again = retry;
        caught.shown += 1;
        return null;
      },
      children: createElement(Route),
    }),
  );
  await settle(root);
  return { root, caught };
}

/** The walk's route as the app draws it on a walk address: the root layout reads `useWalkReady` (its address is the walk's) above the app's boundary and the route. */
async function drawSignInUnderRoot() {
  const { ErrorBoundary } = await import("../core/errors/boundary.tsx");
  const { useWalkReady, walkScreen } = await import("./walk-screen.web");
  const caught: { again?: () => void; shown: number } = { shown: 0 };
  const Route = walkScreen("(onboarding)/sign-in") as ComponentType<object>;
  function RootLayout({ children }: { children: ReactNode }) {
    useWalkReady(true);
    return children;
  }
  const root = hookRoot();
  root.render(
    createElement(RootLayout, {
      children: createElement(ErrorBoundary as unknown as ComponentType<{ children: ReactNode; fallback: (retry: () => void) => ReactNode }>, {
        fallback: (retry) => {
          caught.again = retry;
          caught.shown += 1;
          return null;
        },
        children: createElement(Route),
      }),
    }),
  );
  await settle(root);
  return { root, caught };
}

describe("a walk chunk that never answers, on a first visit", () => {
  // breaks when Start again after the minute only draws the walk again: a request that never answered is never answered by waiting on it again (the browser's
  // loader asks for a script once), so the press must load the page afresh, the first time
  it("holds the routes for a minute, then says so, and one press loads the page afresh", async () => {
    answers = ["never"];
    const { useWalkReady } = await import("./walk-screen.web");
    const seen: boolean[] = [];
    function OpenAt() {
      seen.push(useWalkReady(true));
      return null;
    }
    const routes = hookRoot();
    routes.render(createElement(OpenAt));
    await advance(routes, 59_000);
    expect(seen.at(-1)).toBe(false);
    await advance(routes, 2_000);
    expect(seen.at(-1)).toBe(true);
    // the redirect: the root's wait ends as the walk's screen starts its own, in one commit
    routes.unmount();
    const { caught } = await drawSignInUnderRoot();
    expect(caught.shown).toBeGreaterThan(0);
    caught.again?.();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("a walk chunk asked for ahead that never answers (Log out opened on a dead line)", () => {
  // breaks when the sign-out counts the minute from the preload: the root layout above the walk's route lets the quiet preload through, and the walk says
  // so at once, or within seconds of the sign-out, instead of after the person's own minute
  it("leaves the sign-out its own full minute, then one press loads the page afresh", async () => {
    answers = ["never"];
    const { preloadWalk } = await import("./walk-screen.web");
    preloadWalk();
    await vi.advanceTimersByTimeAsync(70_000);
    const { root, caught } = await drawSignInUnderRoot();
    expect(caught.shown).toBe(0);
    await advance(root, 59_000);
    expect(caught.shown).toBe(0);
    await advance(root, 2_000);
    expect(caught.shown).toBeGreaterThan(0);
    caught.again?.();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("55 s old at the sign-out, still waits the sign-out's own minute", async () => {
    answers = ["never"];
    const { preloadWalk } = await import("./walk-screen.web");
    preloadWalk();
    await vi.advanceTimersByTimeAsync(55_000);
    const { root, caught } = await drawSignInUnderRoot();
    await advance(root, 30_000);
    expect(caught.shown).toBe(0);
  });
});

describe("a slow walk chunk", () => {
  // breaks when the walk gives up on its chunk after 15 s: a line slow enough to take 16 s ends on "Something went wrong" though the chunk arrived
  it("draws the walk the moment it arrives at 16 s, with no press and no error", async () => {
    answers = [16_000];
    const { root, caught } = await drawSignIn();
    await advance(root, 15_500);
    expect(caught.shown).toBe(0);
    expect(drawn).toEqual([]);
    await advance(root, 1_000);
    expect(caught.shown).toBe(0);
    expect(drawn.length).toBeGreaterThan(0);
    expect(reload).not.toHaveBeenCalled();
  });

  // breaks when the routes go on at 15 s for a chunk still on its way: the walk's routes would then wait (or fail) on their own
  it("holds the routes while it is on its way, and lets them go when it arrives", async () => {
    answers = [40_000];
    const { useWalkReady } = await import("./walk-screen.web");
    const seen: boolean[] = [];
    function Probe() {
      seen.push(useWalkReady(true));
      return null;
    }
    const root = hookRoot();
    root.render(createElement(Probe));
    await advance(root, 30_000);
    expect(seen.at(-1)).toBe(false);
    await advance(root, 11_000);
    expect(seen.at(-1)).toBe(true);
  });
});

describe("a walk chunk that never answers", () => {
  // breaks when a draw changes what the next draw does: React draws a screen that threw once more before it shows the boundary, and a second draw that asked
  // again and drew nothing left the person on a blank page for ever (seen in a browser: React's error 520, no error screen)
  it("after the routes went on for it, says so on every draw of the walk's first screen until Start again is pressed", async () => {
    answers = ["never"];
    const { useWalkReady } = await import("./walk-screen.web");
    function Probe() {
      useWalkReady(true);
      return null;
    }
    const routes = hookRoot();
    routes.render(createElement(Probe));
    await advance(routes, 61_000);
    const first = await drawSignIn();
    expect(first.caught.shown).toBeGreaterThan(0);
    const again = await drawSignIn();
    expect(again.caught.shown).toBeGreaterThan(0);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("a walk chunk asked for ahead (Log out opens)", () => {
  // breaks when a preload that went quiet leaves its give-up behind: the sign-out after it goes straight to "Something went wrong"
  it("that is still on its way after a minute leaves no failure for the sign-out: it waits its own minute", async () => {
    answers = ["never"];
    const { preloadWalk } = await import("./walk-screen.web");
    preloadWalk();
    await vi.advanceTimersByTimeAsync(70_000);
    const { root, caught } = await drawSignIn();
    await advance(root, 30_000);
    expect(caught.shown).toBe(0);
    await advance(root, 31_000);
    expect(caught.shown).toBeGreaterThan(0);
  });

  // breaks when an answer to a request that already went quiet is dropped: the sign-out would ask again (here: a request that never answers) and never draw
  it("that answered after the minute draws the sign-out at once", async () => {
    answers = [90_000, "never"];
    const { preloadWalk } = await import("./walk-screen.web");
    preloadWalk();
    await vi.advanceTimersByTimeAsync(180_000);
    const { root, caught } = await drawSignIn();
    await settle(root);
    expect(caught.shown).toBe(0);
    expect(drawn.length).toBeGreaterThan(0);
  });

  it("that failed is asked for again by the sign-out, which then draws", async () => {
    answers = ["error", 1_000];
    const { preloadWalk } = await import("./walk-screen.web");
    preloadWalk();
    await vi.advanceTimersByTimeAsync(5_000);
    const { root, caught } = await drawSignIn();
    await advance(root, 1_500);
    expect(caught.shown).toBe(0);
    expect(drawn.length).toBeGreaterThan(0);
  });
});

// A chunk of the web build that fails to load (a deploy since the page opened took its file away, the network is down, the request never answers) is
// a failure React keeps for the page's life: drawing the screen again asks for nothing. The app's boundary's Start again has to load the page afresh then.
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../test-support/file-path";

vi.mock("react-native", () => ({ StyleSheet: { create: <T>(styles: T) => styles }, View: "View", Platform: { OS: "web" }, useColorScheme: () => "light" }));
vi.mock("../core/ui/button.tsx", () => ({ Button: "Button" }));
vi.mock("../core/ui/text.tsx", () => ({ Text: "Text" }));
vi.mock("../core/errors/reporting.ts", () => ({ reportError: () => undefined }));

const reload = vi.fn();

beforeEach(() => {
  reload.mockClear();
  vi.stubGlobal("location", { reload, pathname: "/" });
  vi.stubGlobal("document", {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock("./walk");
  vi.doUnmock("./late");
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** Start again on the app's boundary (the root layout's, around every route) after it caught `error`: what the person's press does. */
async function startAgainAfter(error: unknown): Promise<void> {
  const { ErrorBoundary } = await import("../core/errors/boundary.tsx");
  let again: (() => void) | undefined;
  const boundary = new ErrorBoundary({
    children: null,
    fallback: (retry) => {
      again = retry;
      return null;
    },
  });
  boundary.state = { ...boundary.state, ...(ErrorBoundary.getDerivedStateFromError as (error: unknown) => object)(error) };
  // drawn outside React: a plain re-draw has nothing to set state on, and says so on the console
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  boundary.render();
  again?.();
}

describe("Start again after a chunk failed", () => {
  // breaks when the walk's chunk failing twice (its one retry included) leaves Start again drawing the same kept failure: a stale tab logging out was stuck
  it("loads the page afresh when the walk's chunk could not be loaded", async () => {
    vi.doMock("./walk", () => {
      throw new Error("Loading chunk /_expo/static/js/web/walk-0.js failed.");
    });
    const { loadWalk } = await import("./walk-screen.web");
    await loadWalk().catch(() => undefined);
    const error = await loadWalk().then(
      () => undefined,
      (failure: unknown) => failure,
    );
    await startAgainAfter(error);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // breaks the same way for every other screen of the web, which come in the late chunk
  it("loads the page afresh when the late screens' chunk could not be loaded", async () => {
    vi.doMock("./late", () => {
      throw new Error("Loading chunk /_expo/static/js/web/late-0.js failed.");
    });
    const { loadLate } = await import("./index.web");
    const error = await loadLate().then(
      () => undefined,
      (failure: unknown) => failure,
    );
    await startAgainAfter(error);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("Start again after anything else", () => {
  it("draws the screen again, and reloads nothing, after a screen's own error", async () => {
    await startAgainAfter(new TypeError("Cannot read properties of undefined (reading 'name')"));
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads after the chunk errors Expo and the boot loader throw, marked or not", async () => {
    const asyncRequire = Object.assign(new Error("Failed to load bundle"), { name: "AsyncRequireError" });
    for (const error of [asyncRequire, new Error("Loading chunk /_expo/static/js/web/GpuGraph-0.js failed."), new Error("Requiring unknown module 4021.")]) {
      reload.mockClear();
      await startAgainAfter(error);
      expect(reload, String(error)).toHaveBeenCalledTimes(1);
    }
  });

  it("never reloads on a phone, which has no document (its one bundle holds every screen)", async () => {
    vi.stubGlobal("document", undefined);
    await startAgainAfter(new Error("Requiring unknown module 4021."));
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("Signing out on the web", () => {
  // breaks when the walk's chunk is first asked for as the session ends: the sign-in it goes to draws blank for one download (and React's 300 ms hold)
  // Delete account is left as it is: its screen is pinned (tools/src/data-controls-screens.test.ts), and the root asks for the walk once the session
  // has ended (app/_layout.tsx), so after a deletion the sign-in draws once that one download is in.
  it("asks for the walk's chunk as soon as the Log out page opens", () => {
    const page = "../features/settings/LogOutScreen.tsx";
    const text = ts.sys.readFile(filePathOf(new URL(page, import.meta.url))) ?? "";
    expect(text, page).toMatch(/useEffect\(\(\) => \{\s*preloadWalk\(\);\s*\}, \[\]\);/);
  });
});

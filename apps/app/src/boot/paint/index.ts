/**
 * The paint stage's door (apps/app/index.ts calls `paint()` once the app chunk has been asked for). It reads the page it is in and hands it to ./stage.ts; it never
 * throws, never awaits, and never waits on the app: whatever goes wrong, the app boots exactly as it would without it.
 */
import { thisPageLogin } from "../../core/companion/web-login.ts";
import { runStage, type StageDoc, type StageElement, type StageEnv } from "./stage.ts";

function browserEnv(): StageEnv {
  const page = globalThis;
  const doc: StageDoc = {
    createElement: (tag) => document.createElement(tag) as unknown as StageElement,
    createElementNS: (namespace, tag) => document.createElementNS(namespace, tag) as unknown as StageElement,
    createTextNode: (text) => document.createTextNode(text),
    body: document.body as unknown as StageElement,
    head: document.head as unknown as StageElement,
    activeElement: () => document.activeElement,
  };
  const media = (query: string): boolean => {
    try {
      return page.matchMedia(query).matches;
    } catch {
      return false;
    }
  };
  return {
    isCompanion: thisPageLogin("web") === "companion",
    doc,
    location: page.location,
    stored: (key) => {
      try {
        return page.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    idb: (() => {
      try {
        return page.indexedDB ?? undefined;
      } catch {
        return undefined;
      }
    })(),
    subtle: page.crypto?.subtle,
    now: () => Date.now(),
    width: page.innerWidth,
    isDark: () => media("(prefers-color-scheme: dark)"),
    isFinePointer: () => media("(hover: hover) and (pointer: fine)"),
    canvas: () => page.getComputedStyle(document.body).backgroundColor,
    later: (run, ms) => {
      const timer = page.setTimeout(run, ms);
      return () => page.clearTimeout(timer);
    },
  };
}

/** The browser has drawn what was just added: a frame was asked for, and its task has run. */
function afterFrame(): Promise<void> {
  return new Promise((resolve) => {
    const raf = globalThis.requestAnimationFrame;
    // a hidden tab draws no frames and throttles timers: nothing to wait for
    if (typeof raf !== "function" || globalThis.document?.visibilityState === "hidden") {
      resolve();
      return;
    }
    raf(() => globalThis.setTimeout(resolve, 0));
  });
}

/**
 * Draws the last chat over the page, when this page keeps one for the login it holds. Once, at the entry. Resolves (never rejects) when the chat is on the screen, or
 * when there is nothing to draw: the app waits for it (src/boot/start.web.ts), so its start does not take the thread from the frame.
 */
export async function paint(): Promise<void> {
  try {
    const result = await runStage(browserEnv());
    if (result.kind === "painted") {
      await afterFrame();
    }
  } catch {
    // a page the stage cannot read draws nothing
  }
}

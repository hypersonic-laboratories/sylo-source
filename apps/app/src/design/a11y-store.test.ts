/** Who the accessibility store tells, and of what: a return to the app must not draw every component that asks about Reduce Motion. */
import { describe, expect, it } from "vitest";

import { createA11yStore } from "./a11y-store";

const START = { reduceMotion: false, reduceTransparency: false, highTextContrast: false, appState: "active" };

describe("the accessibility store", () => {
  it("tells nobody of an answer that says what it already held", () => {
    const store = createA11yStore(START);
    let told = 0;
    store.subscribe(() => {
      told += 1;
    });
    store.emit({ appState: "active" });
    store.emit({ reduceMotion: false });
    store.emit({ highTextContrast: false, reduceTransparency: false });
    expect(told).toBe(0);
    store.emit({ appState: "background" });
    expect(told).toBe(1);
  });

  it("the app leaving and coming back moves only the value that says it is away", () => {
    const store = createA11yStore(START);
    const { away, ...others } = store.reads;
    const before = Object.values(others).map((read) => read());
    store.emit({ appState: "background" });
    expect(away()).toBe(true);
    expect(Object.values(others).map((read) => read())).toEqual(before);
    store.emit({ appState: "active" });
    expect(away()).toBe(false);
  });

  it("every value a hook reads is a boolean or null, never the state itself", () => {
    const store = createA11yStore(START);
    for (const read of Object.values(store.reads)) expect(read() === null || typeof read() === "boolean").toBe(true);
  });

  it("an app that is only inactive is not away", () => {
    const store = createA11yStore(START);
    store.emit({ appState: "inactive" });
    expect(store.reads.away()).toBe(false);
  });

  it("a forced value tells, and wins over the system's", () => {
    const store = createA11yStore(START);
    let told = 0;
    store.subscribe(() => {
      told += 1;
    });
    store.override({ reduceMotion: true });
    expect(told).toBe(1);
    expect(store.reads.reduceMotion()).toBe(true);
    expect(store.reads.systemMotion()).toBe(false);
  });

  it("more contrast is any platform's ask: Android's High contrast text, or iOS / the browser's own, and glass still reads Android's alone", () => {
    const store = createA11yStore(START);
    expect(store.reads.moreContrast()).toBe(false);
    store.emit({ moreContrast: true });
    expect(store.reads.moreContrast()).toBe(true);
    expect(store.reads.highTextContrast()).toBe(false);
    store.emit({ moreContrast: false, highTextContrast: true });
    expect(store.reads.moreContrast()).toBe(true);
  });
});

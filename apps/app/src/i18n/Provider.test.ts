// The language provider on the web, where Korean and Spanish are downloaded (./catalogs.web.ts): what the first frame waits for, what `lang` says, and when a
// download that failed is asked for again. The hooks run in a small stand-in for React (a render is a call; effects run when their inputs change).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const r = vi.hoisted(() => ({
  states: [] as unknown[],
  effects: [] as { deps: unknown[] | undefined; cleanup: unknown }[],
  si: 0,
  ei: 0,
  downloads: [] as { locale: string; resolve: (m: object) => void; reject: (e: Error) => void }[],
}));

vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const useState = (init: unknown) => {
    const k = r.si++;
    if (!(k in r.states)) r.states[k] = typeof init === "function" ? (init as () => unknown)() : init;
    return [r.states[k], (v: unknown) => (r.states[k] = typeof v === "function" ? (v as (p: unknown) => unknown)(r.states[k]) : v)];
  };
  const useEffect = (effect: () => unknown, deps?: unknown[]) => {
    const k = r.ei++;
    const prev = r.effects[k];
    if (prev && deps && prev.deps && deps.every((d, j) => Object.is(d, prev.deps?.[j]))) return;
    if (typeof prev?.cleanup === "function") prev.cleanup();
    r.effects[k] = { deps, cleanup: effect() };
  };
  const useSyncExternalStore = (_subscribe: unknown, get: () => unknown) => get();
  const useCallback = (fn: unknown) => fn;
  const useMemo = (make: () => unknown) => make();
  const useDebugValue = () => undefined;
  const hooks = { useState, useEffect, useSyncExternalStore, useCallback, useMemo, useDebugValue };
  return { ...real, ...hooks, default: { ...real, ...hooks } };
});
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
// the look store as the provider reads it: a selector, its state and its listeners (each `set` tells them, as zustand's does, equal or not)
vi.mock("@/state/look", () => {
  let state = { language: "system" as string, set: (patch: object) => undefined as unknown };
  const listeners = new Set<() => void>();
  state.set = (patch: object) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const useLook = Object.assign((pick: (s: typeof state) => unknown) => pick(state), {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  return { useLook };
});
vi.mock("@lingui/react", () => ({ I18nProvider: (props: { children: unknown }) => props.children }));
vi.mock("./catalogs", () => ({
  catalogOf: (locale: string) =>
    locale === "en"
      ? { hello: ["Hello"] }
      : new Promise((resolve, reject) => {
          r.downloads.push({ locale, resolve, reject });
        }),
}));

const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

async function mount(language: "ko" | "es") {
  vi.resetModules();
  const { useLook } = await import("@/state/look");
  useLook.getState().set({ language });
  const { LanguageProvider } = await import("./Provider");
  const { i18n } = await import("./index");
  const render = () => {
    r.si = 0;
    r.ei = 0;
    return LanguageProvider({ children: "app" }) as unknown;
  };
  return { render, i18n, useLook };
}

beforeEach(() => {
  r.states = [];
  r.effects = [];
  r.downloads.length = 0;
  const html = { lang: "", style: { wordBreak: "" } };
  Object.assign(globalThis, { window: new EventTarget(), document: Object.assign(new EventTarget(), { documentElement: html, visibilityState: "visible" }) });
});
afterEach(() => {
  for (const effect of r.effects) if (typeof effect?.cleanup === "function") effect.cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
});

describe("the language provider on the web", () => {
  // breaks when `lang` follows the language asked for: English words under a Korean tag (and Korean line-breaking) while the catalog is not in
  it("says the page is English while Korean downloads, and Korean once it is shown", async () => {
    const { render } = await mount("ko");
    render();
    expect(document.documentElement.lang).toBe("en");
    r.downloads[0]?.resolve({ hello: ["안녕하세요"] });
    await settle();
    render();
    expect(document.documentElement.lang).toBe("ko");
  });

  // breaks when the first frame waits with no limit: a stalled download holds the whole app back though English is ready
  it("draws in English after its wait, and in Korean when the catalog comes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { render, i18n } = await mount("ko");
    expect(render()).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(render()).not.toBeNull();
    expect(i18n.locale).toBe("en");
    r.downloads[0]?.resolve({ hello: ["안녕하세요"] });
    await settle();
    expect(i18n.locale).toBe("ko");
  });

  // breaks when a failed download is left: picking the same language again changes nothing the provider reads, so English stays for the session
  it("asks again for a failed download when the person picks the language again", async () => {
    const { render, useLook, i18n } = await mount("ko");
    render();
    r.downloads[0]?.reject(new Error("offline"));
    await settle();
    render();
    useLook.getState().set({ language: "ko" });
    await settle();
    expect(r.downloads.map((d) => d.locale)).toEqual(["ko", "ko"]);
    r.downloads[1]?.resolve({ hello: ["안녕하세요"] });
    await settle();
    expect(i18n.locale).toBe("ko");
  });

  it("asks again for a failed download when the page comes back online", async () => {
    const { render } = await mount("es");
    render();
    r.downloads[0]?.reject(new Error("offline"));
    await settle();
    render();
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(r.downloads.map((d) => d.locale)).toEqual(["es", "es"]);
  });
});

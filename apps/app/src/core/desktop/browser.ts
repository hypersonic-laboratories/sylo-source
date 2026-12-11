/** The built-in browser is the desktop app's window alone (./browser.web.ts): a phone has none, and every call here answers that. */
import type { BrowserPage, Frame } from "./browser-shared.ts";

export function hasBrowser(): boolean {
  return false;
}

export function openTab(_url: string, _frame: Frame): Promise<{ readonly tab: number } | { readonly code: string; readonly detail?: string }> {
  return Promise.resolve({ code: "ERR_UNAVAILABLE" });
}

export function showTab(_tab: number, _frame: Frame): Promise<unknown> {
  return Promise.resolve(undefined);
}

export function hideTabs(): Promise<unknown> {
  return Promise.resolve(undefined);
}

export function goTab(_tab: number, _to: string): Promise<boolean> {
  return Promise.resolve(false);
}

export function closeTab(_tab: number): Promise<unknown> {
  return Promise.resolve(undefined);
}

export function readTabs(): Promise<readonly BrowserPage[]> {
  return Promise.resolve([]);
}

export function openOutside(_url: string): Promise<boolean> {
  return Promise.resolve(false);
}

export function pictureOf(_tab: number): Promise<string | undefined> {
  return Promise.resolve(undefined);
}

export function zoomTab(_tab: number, _scale: number): Promise<boolean> {
  return Promise.resolve(false);
}

export function clearBrowsing(): Promise<boolean> {
  return Promise.resolve(false);
}

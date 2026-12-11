/**
 * The desktop app's built-in browser, as the page asks for it (apps/desktop/src-tauri/src/browser.rs): each tab a web view of the window's own, put in the frame the
 * page names, in the window's logical points (the page's CSS pixels). Undefined answers outside the desktop app's window, which has no such browser.
 */
import type { BrowserPage, Frame } from "./browser-shared.ts";
import { tauriInvoke } from "./hands.web.ts";

type Answer = { readonly ok: boolean; readonly code?: string; readonly detail?: string; readonly tab?: number; readonly tabs?: readonly BrowserPage[] };

async function ask(command: string, args: Record<string, unknown> = {}): Promise<Answer | undefined> {
  const invoke = tauriInvoke();
  if (invoke === undefined) {
    return undefined;
  }
  try {
    return (await invoke(command, args)) as Answer;
  } catch (error) {
    // a command the window refused (its capability) or that failed on its way: the reason travels with the answer, for the panel to report
    return { ok: false, code: "ERR_UNOPENED", detail: String(error).slice(0, 300) };
  }
}

/** Whether this window has the built-in browser: the desktop app's alone. */
export function hasBrowser(): boolean {
  return tauriInvoke() !== undefined;
}

/** A new tab at `url` in `frame`, in front; its number, or why not. */
export async function openTab(url: string, frame: Frame): Promise<{ readonly tab: number } | { readonly code: string; readonly detail?: string }> {
  const got = await ask("browser_open", { url, ...frame });
  if (got?.ok === true && typeof got.tab === "number") {
    return { tab: got.tab };
  }
  return { code: got?.code ?? "ERR_UNAVAILABLE", ...(got?.detail === undefined ? {} : { detail: got.detail }) };
}

export function showTab(tab: number, frame: Frame): Promise<unknown> {
  return ask("browser_show", { tab, ...frame });
}

export function hideTabs(): Promise<unknown> {
  return ask("browser_hide");
}

/** Back, forward, reload, or another address for tab `tab`. */
export async function goTab(tab: number, to: "back" | "forward" | "reload" | string): Promise<boolean> {
  return (await ask("browser_go", { tab, to }))?.ok === true;
}

export function closeTab(tab: number): Promise<unknown> {
  return ask("browser_close", { tab });
}

export async function readTabs(): Promise<readonly BrowserPage[]> {
  return (await ask("browser_state"))?.tabs ?? [];
}

/** Hands the address to the system's own browser (the device's `link_open`). */
export async function openOutside(url: string): Promise<boolean> {
  return (await ask("link_open", { url }))?.ok === true;
}

/** A picture of tab `tab`'s page as it is now (a data address), for the panel to show while a menu covers the page; undefined where the window has none. */
export async function pictureOf(tab: number): Promise<string | undefined> {
  const got = (await ask("browser_picture", { tab })) as (Answer & { readonly data?: string }) | undefined;
  return got?.ok === true && typeof got.data === "string" && got.data.startsWith("data:image/") ? got.data : undefined;
}

/** Tab `tab`'s page drawn at `scale` (1 is its own size). */
export async function zoomTab(tab: number, scale: number): Promise<boolean> {
  return (await ask("browser_zoom", { tab, scale }))?.ok === true;
}

/** The built-in browser's cookies and site data cleared (every tab's: they share them). */
export async function clearBrowsing(): Promise<boolean> {
  return (await ask("browser_clear"))?.ok === true;
}

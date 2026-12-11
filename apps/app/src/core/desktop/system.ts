// Which system the desktop app's window runs on, for what the window says this computer is as a device (its label and its registration). The
// window is known by the address Tauri serves it at, as everywhere else in the app (core/companion/web-login.ts), never by a User-Agent: WebView2's
// names Edge and WebKitGTK's names Safari. Windows is `https://tauri.localhost`; macOS and Linux share `tauri://localhost`, told apart by
// `navigator.platform`.
import { isDesktopWindow, type PageAddress } from "../companion/web-login.ts";

export type DesktopSystem = "macos" | "windows" | "linux";

/** The system of a desktop window at `address`, from the platform its web view reports; undefined for any other page. */
export function desktopSystemOf(address: PageAddress | undefined, platform: string | undefined): DesktopSystem | undefined {
  if (address === undefined || !isDesktopWindow(address)) {
    return undefined;
  }
  if (address.hostname === "tauri.localhost") {
    return "windows";
  }
  if (platform?.startsWith("Mac") === true) {
    return "macos";
  }
  return platform?.startsWith("Linux") === true ? "linux" : undefined;
}

/** This page's desktop system: undefined in a browser tab, on a phone, or where the page has no address. */
export function desktopSystem(): DesktopSystem | undefined {
  const address: unknown = Reflect.get(globalThis, "location");
  const browser: unknown = Reflect.get(globalThis, "navigator");
  if (typeof address !== "object" || address === null) {
    return undefined;
  }
  const protocol: unknown = Reflect.get(address, "protocol");
  const hostname: unknown = Reflect.get(address, "hostname");
  const platform: unknown = typeof browser === "object" && browser !== null ? Reflect.get(browser, "platform") : undefined;
  if (typeof protocol !== "string" || typeof hostname !== "string") {
    return undefined;
  }
  return desktopSystemOf({ protocol, hostname }, typeof platform === "string" ? platform : undefined);
}

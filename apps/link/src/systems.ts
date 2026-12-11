// The computers Sylo has a desktop app for, and which one a request comes from. The page offers that one's installer first and keeps the
// others behind "Other systems". The request says nothing more than its headers do: no script runs to ask.
import type { Download } from "./release.ts";

export const SYSTEMS = ["mac", "windows", "linux"] as const;
export type System = (typeof SYSTEMS)[number];

export interface SystemInfo {
  readonly name: string;
  /** What it runs on, in one line. */
  readonly needs: string;
  /** How a new version reaches it, in one line. */
  readonly updates: string;
  /** What to do with the download, in a line or two each. Plain text, or text with one `code` span in backticks. */
  readonly steps: readonly string[];
  /** Its downloads, the first one first. */
  readonly downloads: readonly { readonly download: Download; readonly label: string }[];
}

export const SYSTEM_INFO: Readonly<Record<System, SystemInfo>> = {
  mac: {
    name: "Mac",
    needs: "macOS 14 or later",
    updates: "Sylo updates itself. When an update is ready, choose Restart in Sylo's Settings.",
    steps: ["Open the download and drag Sylo to Applications.", "Open Sylo."],
    downloads: [{ download: "mac", label: "Download for Mac" }],
  },
  windows: {
    name: "Windows",
    needs: "Windows 10 (22H2) or 11, 64-bit (Intel or AMD)",
    updates: "Sylo updates itself. When an update is ready, choose Restart in Sylo's Settings.",
    steps: [
      "Run the installer. Windows may say it protected your PC, because this installer is not signed yet: choose **More info**, then **Run anyway**.",
      "Sylo opens when it is done. It needs no administrator.",
    ],
    downloads: [{ download: "windows", label: "Download for Windows" }],
  },
  linux: {
    name: "Linux",
    needs: "Ubuntu 22.04 or later, Debian 12, 64-bit (Intel or AMD)",
    updates:
      "The AppImage updates itself: when an update is ready, choose Restart in Sylo's Settings. The .deb tells you when a new version is ready and takes you to this page to download it.",
    steps: [
      "AppImage: allow it to run with `chmod +x Sylo*.AppImage`, then open it.",
      ".deb: open it in your software installer, or run `sudo apt install ./Sylo*.deb`.",
    ],
    downloads: [
      { download: "linux-appimage", label: "AppImage (updates itself)" },
      { download: "linux-deb", label: ".deb (Ubuntu, Debian)" },
    ],
  },
};

// Chrome and Edge send the platform as a client hint with every request; it names the system plainly, where their User-Agent is frozen.
const HINTS: Readonly<Record<string, System>> = { '"macOS"': "mac", '"Windows"': "windows", '"Linux"': "linux" };
// A phone or tablet first: Android's User-Agent says Linux, and an iPad asking for desktop sites says it's a Mac, which no header tells apart.
const PHONE = /\b(?:iPhone|iPod|iPad|Android)\b/;
const CHROME_OS = /\bCrOS\b/;

/** The system a request comes from, when it's one with a desktop app. */
export function systemOf(headers: Headers): System | undefined {
  const hint = headers.get("sec-ch-ua-platform");
  if (hint !== null) {
    return HINTS[hint.trim()];
  }
  const userAgent = headers.get("user-agent") ?? "";
  if (PHONE.test(userAgent) || CHROME_OS.test(userAgent)) {
    return undefined;
  }
  if (/\bWindows NT\b/.test(userAgent)) {
    return "windows";
  }
  if (/\bMacintosh\b|\bMac OS X\b/.test(userAgent)) {
    return "mac";
  }
  return /\bLinux\b|\bX11\b/.test(userAgent) ? "linux" : undefined;
}

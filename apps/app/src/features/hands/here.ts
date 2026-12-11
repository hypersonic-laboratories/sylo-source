/**
 * Which computer this desktop window runs on, in the words its pages say: a PC in Windows' window, a Mac's words everywhere else (a Mac's window,
 * and Linux's, which has no hands yet, so none of these pages shows there). Read once: a window never changes system.
 *
 * Dev: a browser tab standing in for the window (devBridge) is a PC's with `?system=windows`.
 */
import { desktopSystem } from "@/core/desktop/system";

export type Here = "Mac" | "PC";

function standIn(): string | null {
  if (typeof __DEV__ === "undefined" || !__DEV__ || typeof location === "undefined") return null;
  return new URLSearchParams(location.search).get("system");
}

/** The word for this window's computer. */
export const HERE: Here = (desktopSystem() ?? standIn()) === "windows" ? "PC" : "Mac";
/** This window is a PC's: its pages say PC and leave out what only a Mac has. */
export const PC_HERE: boolean = HERE === "PC";
/** The platform this window's own host says (`hosts`), for what it looks for among the computers your Sylo lists. */
export const HERE_PLATFORM: "macos" | "windows" = PC_HERE ? "windows" : "macos";

/**
 * MockKeys — INSECURE prototype stand-in for `@sylo/keys`. Nothing here is cryptography.
 *
 * The screens talk to this tiny interface only, so the real, reviewed implementation can replace it
 * without touching UI code:
 *
 *   const { createdAt, deviceLabel } = await keys.createKeys();   // the forge waits on this (honesty source)
 *   const words = keys.generateKit();                              // 24 words, component state only
 *
 * Secret hygiene even in the mock: words are never persisted, logged or sent; callers keep them in
 * component state while visible and drop them on blur/background.
 */
import * as Device from "expo-device";
import { Platform } from "react-native";
import { randomFraction } from "@/core/platform/random";

import { MOCK_WORDLIST } from "./wordlist";

export type KeysResult = { createdAt: number; deviceLabel: string };

export interface SyloKeysMock {
  /** Make the pod key on this device. Resolves when it exists (the forge waits on this, never a timer). */
  createKeys(opts?: { delayMs?: number }): Promise<KeysResult>;
  /** The Emergency Kit: 24 words. Never persisted by the app. */
  generateKit(): string[];
}

/** "iPhone" / "iPad" / "Mac" / "phone" / "browser": the family people say ("Made on this iPhone"). */
export function deviceFamily(): string {
  if (Platform.OS === "web") return "browser";
  if (Platform.OS === "ios") {
    if (Device.deviceType === Device.DeviceType.TABLET) return "iPad";
    if (Device.deviceType === Device.DeviceType.DESKTOP) return "Mac";
    return "iPhone";
  }
  return Device.deviceType === Device.DeviceType.TABLET ? "tablet" : "phone";
}

/** Typical time to make the mock keys. Real generation + PRF wrapping is measured later. */
const DEFAULT_DELAY = 450;

export const keys: SyloKeysMock = {
  createKeys({ delayMs = DEFAULT_DELAY } = {}) {
    return new Promise((resolve) => {
      setTimeout(() => resolve({ createdAt: Date.now(), deviceLabel: deviceFamily() }), delayMs);
    });
  },
  generateKit() {
    // INSECURE: Math.random is not a CSPRNG. The real Kit derives BIP39 words from the pod key.
    // Drawn without repeats: BIP39 allows a repeated word, but on paper a repeat reads as a typo.
    const pool = [...MOCK_WORDLIST];
    const out: string[] = [];
    for (let i = 0; i < 24; i++) out.push(pool.splice(Math.floor(randomFraction() * pool.length), 1)[0]);
    return out;
  },
};

/** "Oct 2, 2026": a record's date, as people say it (a keepsake keeps its year). */
export function formatMadeOn(at: number): string {
  try {
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date(at));
  } catch {
    const d = new Date(at);
    const m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()];
    return `${m} ${d.getDate()}, ${d.getFullYear()}`;
  }
}

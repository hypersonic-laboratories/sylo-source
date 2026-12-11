/** The glyph of each of a call's states and outcomes, as its card in the chat and its row in the Calls list draw it. */
import type { SymbolViewProps } from "expo-symbols";

import type { useTheme } from "@/design";

import type { CallGlyph, CallTone } from "./model";

export const CALL_GLYPHS: Record<CallGlyph, SymbolViewProps["name"]> = {
  phone: { ios: "phone", android: "call", web: "call" },
  live: { ios: "phone.fill", android: "phone_in_talk", web: "phone_in_talk" },
  ask: { ios: "questionmark.bubble", android: "contact_support", web: "contact_support" },
  done: { ios: "checkmark", android: "check", web: "check" },
  booked: { ios: "calendar.badge.checkmark", android: "event_available", web: "event_available" },
  voicemail: { ios: "recordingtape", android: "voicemail", web: "voicemail" },
  missed: { ios: "phone.arrow.up.right", android: "phone_missed", web: "phone_missed" },
  busy: { ios: "phone.badge.waveform", android: "phone_paused", web: "phone_paused" },
  sparks: { ios: "bolt.slash", android: "bolt", web: "bolt" },
  ended: { ios: "phone.down", android: "call_end", web: "call_end" },
  problem: { ios: "exclamationmark.circle", android: "error", web: "error" },
};

/** The face and ink of a call's glyph disc for its tone: live, needs you, settled well, quiet, or a problem. */
export function callToneColor(tone: CallTone, colors: ReturnType<typeof useTheme>["colors"]): { face: string; ink: string } {
  switch (tone) {
    case "live":
      return { face: colors.accent.solid, ink: "#FFFFFF" };
    case "needs":
      return { face: colors.status.warningSubtle, ink: colors.status.warningText };
    case "good":
      return { face: colors.status.successSubtle, ink: colors.status.successText };
    case "problem":
      return { face: colors.status.dangerSubtle, ink: colors.status.dangerText };
    default:
      return { face: colors.bg.sunken, ink: colors.text.secondary };
  }
}

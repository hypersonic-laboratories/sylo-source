/**
 * Presence: ONE store, many renderers. Every visible hedgehog reads
 * from here, so all instances change mood in sync. The mood is derived from facts (`moodFor`), never
 * guessed (truth rules).
 *
 *   const mood = usePresenceMood();
 *   usePresence.getState().setSnapshot({ activity: { label: 'Reading opentable.com', reading: true } });
 */

import { t } from "@lingui/core/macro";
import { create } from "zustand";

import { shownName, spokenName } from "@/i18n/words";

export type Species = "hedgehog" | "fox" | "bunny" | "bear" | "penguin" | "owl";
export type Mood = "idle" | "listening" | "working" | "needsYou" | "guard" | "pleased" | "sealed" | "offline";
export type Gesture =
  | "wave"
  | "milestone"
  | "curl"
  | "uncurl"
  | "peekOn"
  | "peekOff"
  | "bristle"
  | "nod"
  | "stretch"
  | "shieldUp"
  | "shieldDown"
  | "hop"
  | "tiltHead"
  | "lookAt"
  | "blink";
export type PodState = "sealed" | "sealing" | "unsealing" | "awake" | "working" | "unreachable";

export interface PresenceSnapshot {
  agentName: string;
  species: Species;
  /** Server-phrased, never a tool name. */
  /** `thinking`: the turn has started and nothing is running yet (the avatar thinks, then works). */
  /** `step`: the chat turn's own step running now, in its words ("Checking your calendar"), when it is doing something itself. */
  /** `turn`: the activity is the chat turn's own (thinking, a step, writing), not a background task's or a command's: the header's line says the turn's words only then. */
  activity: { label: string; glyph?: string; reading: boolean; thinking?: boolean; step?: string; turn?: true } | null;
  repliedAt: number | null;
  lastReplyNeedsApproval: boolean;
  pendingApprovals: number;
  approvalKind?: "money" | "send" | "other";
  takeover: { reason: string } | null;
  podState: PodState;
  isOffline: boolean;
  vaultFilling: boolean;
  milestoneAt: number | null;
}

export type PresenceUI = { listening: boolean; pullArmed: boolean; pleasedFlash: boolean };

/** Exactly as designed. Order matters: sealed beats offline beats approvals beats work. */
export function moodFor(s: PresenceSnapshot, ui: PresenceUI): Mood {
  if (s.podState === "sealed" || s.podState === "sealing") return "sealed";
  if (s.isOffline || s.podState === "unreachable") return "offline"; // offline is NEVER sleeping
  if (s.pendingApprovals > 0 && s.approvalKind && s.approvalKind !== "other") return "guard";
  if (s.pendingApprovals > 0 || s.takeover) return "needsYou";
  if (ui.pleasedFlash) return "pleased"; // 1.4 s after a reply; skipped if it needs approval
  if (s.activity) return "working";
  if (ui.listening || ui.pullArmed) return "listening";
  return "idle";
}

/** One accessibility label for the presence (the mascot itself is hidden from VoiceOver). */
export function presenceLabel(s: PresenceSnapshot, mood: Mood): string {
  const name = spokenName(s.agentName);
  switch (mood) {
    case "working": {
      if (!s.activity) return t`${name}, working`;
      const doing = s.activity.label;
      return t`${name}, working: ${doing}`;
    }
    case "needsYou":
    case "guard":
      return t`${name} needs you`;
    case "sealed":
      return t`${name} is sealed`;
    case "offline":
      return t`${name} is offline`;
    case "listening":
      return t`${name} is listening`;
    default:
      return name;
  }
}

const initialSnapshot: PresenceSnapshot = {
  agentName: "Sylo",
  species: "hedgehog",
  activity: null,
  repliedAt: null,
  lastReplyNeedsApproval: false,
  pendingApprovals: 0,
  takeover: null,
  podState: "awake",
  isOffline: false,
  vaultFilling: false,
  milestoneAt: null,
};

type PresenceStore = {
  snapshot: PresenceSnapshot;
  ui: PresenceUI;
  /** Last one-shot gesture and when it fired; renderers play it once, then return to the mood. */
  gesture: { name: Gesture; at: number } | null;
  setSnapshot: (patch: Partial<PresenceSnapshot>) => void;
  setUI: (patch: Partial<PresenceUI>) => void;
  /** Fire a one-shot gesture (e.g. 'wave' on first run). */
  play: (name: Gesture) => void;
  /**
   * How many private fields are being typed into right now (a password, a code, recovery words): while any is, every Sylo on screen
   * covers its eyes. Screens hold one through `useCoverEyes` (./cover.ts), never by hand.
   */
  covering: number;
  /** Hold the cover; the returned release lets go of it once, after a short grace (so moving between two private fields never peeks). */
  coverEyes: () => () => void;
  reset: () => void;
};

/** How long the paws stay up after the last private field lets go: focus hopping from one field to the next never shows a peek. */
export const COVER_GRACE_MS = 350;

export const usePresence = create<PresenceStore>()((set, get) => ({
  snapshot: initialSnapshot,
  ui: { listening: false, pullArmed: false, pleasedFlash: false },
  gesture: null,
  // a patch that changes nothing keeps the snapshot: the live chat sets it on every draw, and each Sylo on screen would render again
  setSnapshot: (patch) => set((s) => (samePatch(s.snapshot, patch) ? s : { snapshot: { ...s.snapshot, ...patch } })),
  setUI: (patch) => set((s) => ({ ui: { ...s.ui, ...patch } })),
  play: (name) => set({ gesture: { name, at: Date.now() } }),
  covering: 0,
  coverEyes: () => {
    set({ covering: get().covering + 1 });
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      setTimeout(() => set({ covering: Math.max(0, get().covering - 1) }), COVER_GRACE_MS);
    };
  },
  reset: () => set({ snapshot: initialSnapshot, ui: { listening: false, pullArmed: false, pleasedFlash: false }, gesture: null, covering: 0 }),
}));

/** The derived mood. Re-renders only when the mood changes. */
export function usePresenceMood(): Mood {
  return usePresence((s) => moodFor(s.snapshot, s.ui));
}

export function useAgentName(): string {
  return shownName(usePresence((s) => s.snapshot.agentName));
}

/** Dev helper: put the store into the facts that produce a given mood (lab / ?state=). */
export function snapshotForMood(mood: Mood): { snapshot: Partial<PresenceSnapshot>; ui: Partial<PresenceUI> } {
  const clean: Partial<PresenceSnapshot> = {
    activity: null,
    pendingApprovals: 0,
    approvalKind: undefined,
    takeover: null,
    podState: "awake",
    isOffline: false,
  };
  const ui: Partial<PresenceUI> = { listening: false, pullArmed: false, pleasedFlash: false };
  switch (mood) {
    case "working":
      return { snapshot: { ...clean, activity: { label: "Reading opentable.com", reading: true }, podState: "working" }, ui };
    case "needsYou":
      return { snapshot: { ...clean, pendingApprovals: 1, approvalKind: "other" }, ui };
    case "guard":
      return { snapshot: { ...clean, pendingApprovals: 1, approvalKind: "money" }, ui };
    case "pleased":
      return { snapshot: clean, ui: { ...ui, pleasedFlash: true } };
    case "sealed":
      return { snapshot: { ...clean, podState: "sealed" }, ui };
    case "offline":
      return { snapshot: { ...clean, isOffline: true }, ui };
    case "listening":
      return { snapshot: clean, ui: { ...ui, listening: true } };
    default:
      return { snapshot: clean, ui };
  }
}

// one level deep: the activity and the takeover are small flat objects, made afresh by the code that sets them
function samePatch(snapshot: PresenceSnapshot, patch: Partial<PresenceSnapshot>): boolean {
  return (Object.keys(patch) as (keyof PresenceSnapshot)[]).every((key) => sameValue(snapshot[key], patch[key]));
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

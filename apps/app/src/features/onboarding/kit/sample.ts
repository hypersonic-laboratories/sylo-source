/**
 * The Kit's dev states, on the sample-data build only: a stand-in Recovery whose words are sample words from the prototype's list (never an
 * account's), and a short script per state that walks the real KitFlow there. Never reachable in a build with a backend
 * (screens/(onboarding)/recovery-words.tsx uses these only when MOCK).
 */
import type { KeepResult, SavedKit } from "@/core/recovery/kit-store";
import type { Recovery, SaveResult } from "@/core/recovery/recovery";
import { keys } from "@/keys/mock";

import type { KitFlow } from "./flow";

export type KitDevState = "checking" | "sealed" | "open" | "shown" | "saving" | "network" | "refused" | "cannot" | "device" | "unreachable";

export const KIT_DEV_STATES: readonly KitDevState[] = [
  "checking",
  "sealed",
  "open",
  "shown",
  "saving",
  "network",
  "refused",
  "cannot",
  "device",
  "unreachable",
];

export function isKitDevState(state: string | undefined): state is KitDevState {
  return state !== undefined && (KIT_DEV_STATES as readonly string[]).includes(state);
}

const never = <T>() => new Promise<T>(() => {});

/** A Kit store held in memory, for the sample-data build: "Save it for me" and the offer at sign-in on stand-in words, never an account's. */
export function sampleKit(saved?: string): SavedKit {
  let held = saved;
  return {
    availability: async () => "synced",
    save: async (words): Promise<KeepResult> => {
      held = words;
      return { ok: true, keeping: "synced" };
    },
    find: async () => held,
    presence: async () => (held === undefined ? "none" : "saved"),
    remove: async () => {
      held = undefined;
      return true;
    },
  };
}

/** A Recovery that answers as the state needs, with sample words. Undefined: a device that can't make words. */
export function sampleRecovery(state: KitDevState): Recovery | undefined {
  if (state === "cannot") return undefined;
  const save = async (): Promise<SaveResult> => {
    if (state === "saving") return never();
    await new Promise((resolve) => setTimeout(resolve, 600));
    if (state === "network") return { ok: false, problem: "network" };
    if (state === "refused") return { ok: false, problem: "refused" };
    return { ok: true };
  };
  const kit = sampleKit();
  return {
    kit,
    status: async () => {
      if (state === "checking") return never();
      return state === "unreachable" ? { kind: "unknown" } : { kind: "none" };
    },
    show: async () => {
      const words = keys.generateKit();
      return { words, save, keep: () => kit.save(words.join(" ")) };
    },
    join: async () => ({ ok: false, problem: { kind: "refused" } }),
    ...(state === "device" ? { deviceProblem: async () => "no_screen_lock" as const } : {}),
  };
}

/** Walks the flow to the state, as a person would: peel, look, press. */
export async function playKitState(flow: KitFlow, state: KitDevState): Promise<void> {
  await flow.start();
  if (!["open", "shown", "saving", "network", "refused"].includes(state)) return;
  await flow.peel();
  if (state === "open") return;
  flow.seen();
  if (state === "shown") return;
  await flow.save();
}

/**
 * Slack (Settings → Slack): link your Slack identity to this Sylo, add Sylo to a workspace, and choose where Code may start from Slack.
 *
 * The account side is the gateway API (slack-link: a single-use state, then the signed-in device confirms "Link @name in <workspace> to this Sylo?"); until its
 * client lands this store holds the state the screen draws, seeded in dev (`?state=none|confirm|linked|nocode`). Code on a machine is the host's own switch
 * (`hands_set_slack_code`): this Mac's is read from the hands state, the other machines' are shown and may only be turned OFF.
 */
import { create } from "zustand";

import { randomBytes } from "@/core/platform/random";

export type Machine = { id: string; name: string; here: boolean; on: boolean };
export type Thread = { id: string; title: string; machine: string; when: string };
export type SlackPhase = "none" | "confirm" | "linked";

export type SlackState = {
  phase: SlackPhase;
  workspace: string;
  handle: string;
  installed: boolean;
  /** the one-time 8 digits the edge asks for before it sends the browser to Slack (anti-forwarding); shown only here, on this device */
  code: string;
  machines: Machine[];
  threads: Thread[];
};

export type SlackSeed = "none" | "confirm" | "linked" | "nocode";

const MACHINES: Machine[] = [
  { id: "m1", name: "Maya’s MacBook Pro", here: true, on: true },
  { id: "m2", name: "Studio Mac mini", here: false, on: true },
  { id: "m3", name: "Office iMac", here: false, on: false },
];

const THREADS: Thread[] = [
  { id: "t1", title: "Fix the flaky upload test", machine: "Maya’s MacBook Pro", when: "12 min ago" },
  { id: "t2", title: "Bump the SDK and run the suite", machine: "Studio Mac mini", when: "Yesterday" },
];

export const SEEDS: Record<SlackSeed, SlackState> = {
  none: { phase: "none", workspace: "Northwind", handle: "", installed: false, code: "", machines: [], threads: [] },
  confirm: { phase: "confirm", workspace: "Northwind", handle: "@maya", installed: false, code: "48271930", machines: [], threads: [] },
  linked: { phase: "linked", workspace: "Northwind", handle: "@maya", installed: true, code: "", machines: MACHINES, threads: THREADS },
  nocode: {
    phase: "linked",
    workspace: "Northwind",
    handle: "@maya",
    installed: false,
    code: "",
    machines: MACHINES.map((m) => ({ ...m, on: false })),
    threads: [],
  },
};

/** 8 digits from the platform's random source; until the gateway client lands the store makes its own. */
function newCode(): string {
  const b = randomBytes(4);
  const n = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  return String(n % 100_000_000).padStart(8, "0");
}

type Actions = {
  seed: (name: SlackSeed) => void;
  begin: () => void;
  confirm: () => void;
  unlink: () => void;
  install: () => void;
  setMachine: (id: string, on: boolean) => void;
};

export const useSlack = create<SlackState & Actions>((set) => ({
  ...SEEDS.none,
  seed: (name) => set({ ...SEEDS[name] }),
  begin: () => set({ phase: "confirm", handle: "@maya", code: newCode() }),
  confirm: () => set({ phase: "linked", code: "" }),
  unlink: () => set({ ...SEEDS.none }),
  install: () => set({ installed: true }),
  setMachine: (id, on) => set((s) => ({ machines: s.machines.map((m) => (m.id === id ? { ...m, on } : m)) })),
}));

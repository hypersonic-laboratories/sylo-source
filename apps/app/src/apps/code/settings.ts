/**
 * Remote's settings: what the thread shows, and what a Claude Code session may use of your Sylo. One person's, on this device (./settingsKept.ts keeps them);
 * the switches apply to every computer.
 *
 *   tools        show the tool calls a session makes in the thread. Off: just the conversation, as the main chat shows it (a question before a tool still comes up)
 *   memory       Memory
 *   journalWrite the session may add a line of its own to the Journal
 *   journalRead  the session may read the Journal
 *   tasks        Tasks (and, with allTasks, every task of yours; otherwise only the ones it started)
 *   browser      the person's Chrome
 *   vault        fill a login or card by reference; every fill still asks on the phone
 *   picturesInPanel  a picture link opens in the Files panel of a wide window; off, it opens in the zoomable lightbox as on a phone
 *   pay          pay through Sylo's payment flow; every payment still asks on the phone
 *
 * The defaults follow the Journal and Remote designs: what a coding session needs to help with code and errands is on (memory without sensitive facts,
 * its own tasks, the browser, a line in the Journal); what would send a life history or money to an outside model's provider is off (reading the Journal,
 * the Vault, payments). `allows` is the one door whatever enforces these reads (the `sylo` command tool, lane remote-tools; the Journal's switch, lane journal).
 */
import { create } from "zustand";

export const SWITCHES = ["tools", "memory", "journalWrite", "journalRead", "tasks", "allTasks", "browser", "vault", "pay", "picturesInPanel"] as const;
export type Switch = (typeof SWITCHES)[number];
export type Switches = Readonly<Record<Switch, boolean>>;

export const DEFAULTS: Switches = {
  tools: false,
  memory: true,
  journalWrite: true,
  journalRead: false,
  tasks: true,
  allTasks: false,
  browser: true,
  vault: false,
  pay: false,
  picturesInPanel: false,
};

export const useCodeSettings = create<Switches>(() => DEFAULTS);

export function setSwitch(key: Switch, on: boolean): void {
  useCodeSettings.setState({ [key]: on });
}

/** The whole record from whatever was stored: a key it lacks (a switch added since) takes its default, anything that is not a switch is dropped. */
export function readSwitches(stored: unknown): Switches {
  const out: Record<Switch, boolean> = { ...DEFAULTS };
  if (typeof stored === "object" && stored !== null) {
    for (const key of SWITCHES) {
      const v = (stored as Record<string, unknown>)[key];
      if (typeof v === "boolean") out[key] = v;
    }
  }
  return out;
}

/** Whether a session may use `what` now. A scope that needs its parent (all tasks) is off while the parent is. */
export function allows(what: Exclude<Switch, "tools" | "picturesInPanel">, from: Switches = useCodeSettings.getState()): boolean {
  return what === "allTasks" ? from.tasks && from.allTasks : from[what];
}

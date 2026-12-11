/**
 * The person's model choice for every screen that shows it: the Model page, the Model row in Settings, and AI & your data. ONE store, fed by whoever
 * drives it: your Sylo over the live chat's connection (./model-link.ts), or, in a dev build and behind a dev route alone, the sample
 * (./model-sample.ts). The screens read it and call its actions; they never ask which driver they have.
 *
 *   useModel.getState().check("openrouter", key)     // the key goes to the driver and no further: it is never kept here
 *   useModel.getState().change({ version, use, … })  // the change, whole
 *
 * Everything here is in memory and one session's. The API key is the screen's own state until it is sent; this store holds the models a key can
 * run, the provider and the last word, never the key.
 */
import type { ModelLinkGiveFrame, ModelProvider, ModelSetFrame, ModelSettingsFrame } from "@sylo/protocol/client/model";
import { create } from "zustand";
import { IDLE, type LinkEvent, type LinkFlow, linkActive, linkHeard, linkReconciled } from "./model-chatgpt";
import { connectionsOf, removeChange } from "./model-connections";
import { forgetModelNames, readModelNames, rememberModelNames } from "./model-names";
import { answered, begin, canBegin, type Flow, flowOf, forgetChecked, heard, settled, unsheeted } from "./model-settings";

/** What acts on the choice for one driver. Each answer comes back through the store's `heard*` actions. */
export interface ModelDriver {
  /** Lists the models: with a key, the ones it can run; without, the provider's list before any key (or the one stored for it). */
  check(provider: ModelProvider, apiKey: string | undefined, opId: string): void;
  set(change: Omit<ModelSetFrame, "type" | "opId">, opId: string): void;
  /** Signing in to ChatGPT (rules 941 and 942), where this driver can: absent, there is no such sign-in on this connection. */
  link?: {
    start(opId: string): void;
    cancel(opId: string): void;
    /** The `local` route's hand-over: the tokens go once, over the connection, and are never kept. */
    give(link: Omit<ModelLinkGiveFrame, "type" | "opId">, opId: string): void;
  };
}

type ModelState = {
  driver: ModelDriver | null;
  takes: boolean;
  /** Whether your Sylo signs the person in to ChatGPT on this connection (minor 110 or more). */
  takesLink: boolean;
  flow: Flow;
  /** This device's ChatGPT sign-in: only this device's, only this session's. */
  link: LinkFlow;
  /** Model names heard in a list, by id (and kept on this device between launches), so a kept model reads as its name. */
  names: Readonly<Record<string, string>>;
};

type ModelActions = {
  /** Makes `driver` the one the choice goes to, or none; the state of the one before is let go. */
  drive(driver: ModelDriver | null, takes?: boolean, takesLink?: boolean): void;
  /** Lists a provider's models (with a key, the ones it can run): false when one is on its way, or nothing is driving. */
  check(provider: ModelProvider, apiKey?: string): boolean;
  /** Changes the choice, whole: false when one is on its way, or nothing is driving. */
  change(change: Omit<ModelSetFrame, "type" | "opId">, provider?: ModelProvider): boolean;
  /** Removes a connection: its key is forgotten, and Sylo answers if it was the one. False when one is on its way, nothing is driving, or it can't be said. */
  remove(provider: ModelProvider): boolean;
  /**
   * Starts a ChatGPT sign-in on the `code` route: false when one is on its way, or nothing here can. The `local` route (the person's own device signs in on its
   * loopback address and hands the sign-in over with `driver.link.give`) has no runner on the device yet, and ChatGPT is not offered where a deployment names it
   * (./model-chatgpt chatgptOffered).
   */
  startLink(): boolean;
  /** Stops a sign-in on its way or waiting for the person, and lets it go. */
  cancelLink(): void;
  /** The sign-in is let go (a sheet closed): stopped first if it was still waiting. */
  settleLink(): void;
  heardLink(event: LinkEvent): void;
  /** Names heard outside a list (the Local model's, from the Mac's own apps): kept like a list's, so a kept model reads as its name. */
  heardNames(named: Readonly<Record<string, string>>): void;
  /** The key typed changed, or another provider was chosen: the models its check listed are let go. */
  forgetChecked(): void;
  /** What the last operation said is let go (a sheet opened or closed). */
  settle(): void;
  /** The guided sheet closed with its change still on its way: the page shows how it went. */
  leaveSheet(): void;
  // what a driver tells
  heardSettings(frame: ModelSettingsFrame | undefined): void;
  heardAnswer(event: Parameters<typeof answered>[1]): void;
  heardTakes(takes: boolean, takesLink?: boolean): void;
  reset(): void;
};

const initial = (): ModelState => ({ driver: null, takes: false, takesLink: false, flow: {}, link: IDLE, names: readModelNames() });

let asked = 0;
const nextOpId = () => `model${++asked}`;

export const useModel = create<ModelState & ModelActions>()((set, get) => ({
  ...initial(),
  drive: (driver, takes = driver !== null, takesLink = false) =>
    set(driver === null ? initial() : { driver, takes, takesLink: takesLink && driver.link !== undefined, flow: {}, link: IDLE, names: readModelNames() }),
  check: (provider, apiKey) => {
    const { driver, flow } = get();
    if (driver === null || !canBegin(flow)) return false;
    const opId = nextOpId();
    // no key sent and none kept for it: the list is the provider's general one; else it is what the key can run
    const kept = flow.held?.connections?.some((row) => row.provider === provider) ?? flow.held?.provider === provider;
    set({ flow: begin(flow, "check", opId, provider, false, apiKey === undefined && !kept ? "public" : "live") });
    driver.check(provider, apiKey, opId);
    return true;
  },
  change: (change, provider) => {
    const { driver, flow } = get();
    if (driver === null || !canBegin(flow)) return false;
    const opId = nextOpId();
    set({ flow: begin(flow, "set", opId, provider ?? change.provider, change.apiKey !== undefined) });
    driver.set(change, opId);
    return true;
  },
  remove: (provider) => {
    const { flow } = get();
    // the keys kept are forgotten in the change that says who answers next (rule 905)
    return get().change(removeChange(flow, connectionsOf(flow.held), provider), provider);
  },
  startLink: () => {
    const { driver, link, takesLink } = get();
    if (driver?.link === undefined || !takesLink || linkActive(link)) return false;
    const opId = `link${++asked}`;
    set({ link: { phase: "starting", opId } });
    driver.link.start(opId);
    return true;
  },
  cancelLink: () => {
    const { driver, link } = get();
    if (linkActive(link)) driver?.link?.cancel(link.opId);
    set({ link: IDLE });
  },
  settleLink: () => get().cancelLink(),
  heardLink: (event) => set((state) => ({ link: linkHeard(state.link, event) })),
  forgetChecked: () => set((state) => ({ flow: forgetChecked(state.flow) })),
  settle: () => set((state) => ({ flow: settled(state.flow) })),
  leaveSheet: () => set((state) => ({ flow: unsheeted(state.flow) })),
  heardSettings: (frame) =>
    set((state) => ({
      flow: frame === undefined ? flowOf(undefined) : heard(state.flow, frame),
      // a sign-in the device lost track of (the connection dropped after the person approved) reads as done once the settings hold it
      link: linkReconciled(state.link, frame?.connections?.some((row) => row.provider === "chatgpt" && row.state === "ok") === true),
    })),
  heardAnswer: (event) =>
    set((state) => {
      const named = (event.models ?? []).filter((m) => m.name !== undefined);
      if (named.length === 0) {
        return { flow: answered(state.flow, event), names: state.names };
      }
      // a name heard again is the latest: it moves to the end, where the oldest are the ones let go first
      const heard = Object.fromEntries(named.map((m) => [m.id, m.name as string]));
      const names = { ...Object.fromEntries(Object.entries(state.names).filter(([id]) => !(id in heard))), ...heard };
      if (JSON.stringify(names) !== JSON.stringify(state.names)) {
        rememberModelNames(
          names,
          connectionsOf(state.flow.held).flatMap((row) => (row.modelId === undefined ? [] : [row.modelId])),
        );
      }
      return { flow: answered(state.flow, event), names };
    }),
  heardNames: (named) =>
    set((state) => {
      const names = { ...Object.fromEntries(Object.entries(state.names).filter(([id]) => !(id in named))), ...named };
      rememberModelNames(names, [...Object.keys(named), ...connectionsOf(state.flow.held).flatMap((row) => (row.modelId === undefined ? [] : [row.modelId]))]);
      return { names };
    }),
  heardTakes: (takes, takesLink) => set(takesLink === undefined ? { takes } : { takes, takesLink: takesLink && get().driver?.link !== undefined }),
  reset: () => set(initial()),
}));

/** Sign-out: the names kept on this device and the ones held in memory are let go, so the next person starts from nothing of this one's. */
export function forgetModel(): void {
  forgetModelNames();
  useModel.getState().reset();
}

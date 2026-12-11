/** The source the custom connectors' screens run on: the session's core, or the sample store in the sample-data build, and the hooks to read it. */
import { useLayoutEffect, useSyncExternalStore } from "react";
import { MOCK } from "@/api/config";
import { useSession } from "@/session/session";
import { devServers, sampleCustom } from "./custom-sample";
import type { CustomSource, CustomState } from "./custom-source";

const sample = sampleCustom(devServers("one"));
let devState: string | undefined;
const OFF: CustomSource = {
  subscribe: () => () => undefined,
  getState: () => ({ status: "off", servers: [], removals: {} }),
  proposed: () => undefined,
  probe: () => Promise.resolve({ ok: false, code: "not_available" }),
  connect: () => Promise.resolve({ kind: "failed", code: "not_available" }),
  cancel: () => undefined,
  disconnect: () => Promise.resolve(false),
  remove: () => Promise.resolve(false),
  refresh: () => Promise.resolve(),
};

/** Dev, in the sample-data build only: puts the sample servers of a state in place (a layout effect: never a store write during a render). */
export function useDevCustom(state: string | undefined): void {
  useLayoutEffect(() => {
    if (!MOCK || state === undefined || state === devState) return;
    devState = state;
    sample.reset(devServers(state));
  }, [state]);
}

export function useCustomSource(): CustomSource {
  const core = useSession((s) => s.custom);
  if (MOCK) return sample;
  return core ?? OFF;
}

export function useCustomState(source: CustomSource): CustomState {
  return useSyncExternalStore(source.subscribe, source.getState, source.getState);
}

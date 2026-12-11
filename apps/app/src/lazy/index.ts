// Phones and tests: the late components are read with the app, as ordinary imports. The web's file (./index.web.ts) fetches them after the chat is up.
import { type ComponentType, createElement } from "react";

import * as LateModule from "./late";
import * as RemoteModule from "./screens-remote";

type Late = typeof LateModule;

/** The component `name` of ./late. It is read when the component first draws, never when this is called: the modules that call this are among those ./late reads. */
export function lateComponent<N extends keyof Late>(name: N, _when: "idle" | "now" = "idle"): Late[N] {
  return function LateComponent(props: object) {
    // biome-ignore lint/performance/noDynamicNamespaceImportAccess: one component of the table, picked by name when it draws.
    return createElement(LateModule[name] as ComponentType<object>, props);
  } as unknown as Late[N];
}

/** Remote's screens whole (the web fetches them as a chunk of their own; phones have them already). */
export function loadRemote(): Promise<typeof RemoteModule> {
  return Promise.resolve(RemoteModule);
}

/** The late module whole (the web fetches it as a chunk; phones have it already). */
export function loadLate(): Promise<Late> {
  return Promise.resolve(LateModule);
}

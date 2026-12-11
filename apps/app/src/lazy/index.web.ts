// The web: the components of ./late come as one chunk once the page has settled (or, with "now", when first drawn), so the first screen carries
// none of them. Until a component has arrived it draws nothing: each is a panel or a layer that starts closed or quiet.
import { type ComponentType, createElement, lazy, Suspense, useEffect, useState } from "react";

import { chunkFailure } from "@/core/errors/chunk-failure";

import type * as LateModule from "./late";
import type * as RemoteModule from "./screens-remote";

type Late = typeof LateModule;
type Remote = typeof RemoteModule;

let chunk: Promise<Late> | undefined;
/** The one request for the chunk, made once. */
export function loadLate(): Promise<Late> {
  // a failed request is asked for again by the next caller, never kept
  chunk ??= import("./late")
    .then((late) => {
      // once the page has settled and this has come, Remote's screens too: a visit later finds them there (they are small)
      loadRemote().catch(() => undefined);
      return late;
    })
    .catch((error: unknown) => {
      chunk = undefined;
      // marked as a chunk's: Start again on the error screen loads the page afresh (core/errors/chunk-failure.ts)
      throw chunkFailure(error);
    });
  return chunk;
}

let remote: Promise<Remote> | undefined;
/** The one request for Remote's screens (./screens-remote), made once: a chunk of its own, so a visit to Remote does not wait for the late chunk. */
export function loadRemote(): Promise<Remote> {
  remote ??= import("./screens-remote").catch((error: unknown) => {
    remote = undefined;
    throw chunkFailure(error);
  });
  return remote;
}

function afterIdle(run: () => void): () => void {
  // after the page's own load, so the chunk never competes with the script and fonts the first screen needs
  let cancelled = false;
  const go = () => {
    if (cancelled) return;
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => !cancelled && run(), { timeout: 3000 });
    else setTimeout(() => !cancelled && run(), 200);
  };
  if (document.readyState === "complete") go();
  else window.addEventListener("load", go, { once: true });
  return () => {
    cancelled = true;
    window.removeEventListener("load", go);
  };
}

/** The component `name` of ./late, drawn once the page has settled ("idle") or as soon as it is first drawn ("now"). */
export function lateComponent<N extends keyof Late>(name: N, when: "idle" | "now" = "idle"): Late[N] {
  const Inner = lazy(() => loadLate().then((m) => ({ default: m[name] as ComponentType<object> })));
  function Late(props: object) {
    const [ready, setReady] = useState(when === "now");
    useEffect(() => (ready ? undefined : afterIdle(() => setReady(true))), [ready]);
    return ready ? createElement(Suspense, { fallback: null }, createElement(Inner, props)) : null;
  }
  return Late as unknown as Late[N];
}

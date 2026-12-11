// The hook the web build's sign-in page uses: `useBrowserJoin`, a browser logging in through one of the person's full devices. It makes its
// core once for the page's life (browser-join.ts), reading the latest sources at each step, and starts showing a code at once; once the login
// is kept, the companion core's `kept` says so, and the chat connects with `companionChatInput` (core/companion). The page decides nothing.
//
//   const join = useBrowserJoin(sources);   // join.code, join.link, join.secondsLeft, join.step, join.ended, join.retry()
//
// - `step`: browser-join.ts `BrowserJoinStep`; `isAvailable`: whether this build can log a browser in (a backend, a companion core).
// - `code`, `link`, `secondsLeft`: the code shown as `K7MPQ-9WX4J`, the pairing link a QR holds (where this build has a link host), and the
//   whole seconds until a new code replaces it, ticking each second while one is shown.
// - `ended`: why it ended, `{ code, line }`, the line to show as it is; `retry()` starts again with a new code.
import { useEffect, useState, useSyncExternalStore } from "react";
import type { CompanionCore } from "../companion/companion-core.ts";
import type { Environment } from "../config/endpoints.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes crypto.native.ts on phones and crypto.ts on the web.
import { openCrypto } from "../device/crypto";
import type { FetchFn } from "../device/enroll.ts";
import { type Answered, type JoinerBackend, joinerBackend } from "./backend.ts";
import { BrowserJoinCore, type BrowserJoinSnapshot } from "./browser-join.ts";
import { deviceLabel } from "./label.ts";
import { useLatest, useSecondsLeft } from "./use-pairing.ts";

/** What a browser's login needs: its companion core, the build's environment and addresses. */
export interface BrowserJoinSources {
  readonly companion: CompanionCore;
  readonly environment: Environment;
  readonly apiOrigin: string;
  readonly edgeOrigin: string;
  /** The build's link host, for a QR's link; none on a local build. */
  readonly linkHost?: string;
  readonly fetch?: FetchFn;
}

export type BrowserJoinState = BrowserJoinSnapshot & {
  /** Whole seconds until the code shown stops working and a new one replaces it; undefined while none is shown. */
  readonly secondsLeft: number | undefined;
  readonly isAvailable: boolean;
  retry(): void;
};

const IDLE: BrowserJoinSnapshot = Object.freeze({ step: "idle" });
const UNAVAILABLE: Promise<Answered<never>> = Promise.resolve({ ok: false, code: "no_device" });

/** A browser logging in: one core for the page's life, showing its code from the start. */
export function useBrowserJoin(sources: BrowserJoinSources | undefined): BrowserJoinState {
  const latest = useLatest(sources);
  const [core] = useState(() => {
    const routes = (): JoinerBackend | undefined => {
      const current = latest.current;
      return current === undefined
        ? undefined
        : joinerBackend({ apiOrigin: current.apiOrigin, edgeOrigin: current.edgeOrigin, ...(current.fetch === undefined ? {} : { fetch: current.fetch }) });
    };
    return new BrowserJoinCore({
      crypto: async () => {
        const environment = latest.current?.environment;
        return environment === undefined ? undefined : openCrypto(environment);
      },
      companion: {
        newSessionKey: () => required(latest.current).companion.newSessionKey(),
        forgetKey: () => required(latest.current).companion.forgetKey(),
        keep: (login) => required(latest.current).companion.keep(login),
      },
      backend: {
        post: (made) => routes()?.post(made) ?? UNAVAILABLE,
        offer: (pairing, body) => routes()?.offer(pairing, body) ?? UNAVAILABLE,
        poll: (pairing, ticket) => routes()?.poll(pairing, ticket) ?? UNAVAILABLE,
        place: () => routes()?.place() ?? UNAVAILABLE,
      },
      label: deviceLabel,
      linkHost: () => latest.current?.linkHost,
    });
  });
  const isAvailable = sources !== undefined;
  useEffect(() => {
    if (isAvailable) {
      core.show();
    }
  }, [core, isAvailable]);
  useEffect(() => () => core.dispose(), [core]);
  const snapshot = useSyncExternalStore(core.subscribe, core.getSnapshot, () => IDLE);
  const secondsLeft = useSecondsLeft(snapshot.expires);
  return { ...snapshot, secondsLeft, isAvailable, retry: () => core.retry() };
}

function required(sources: BrowserJoinSources | undefined): BrowserJoinSources {
  if (sources === undefined) {
    throw new Error("no companion core to log this browser in with");
  }
  return sources;
}

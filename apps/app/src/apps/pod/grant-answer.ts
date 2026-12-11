/**
 * What the grant sheet shows between Allow and the pod's answer. The sheet leaves only on the grants frame that lists the app at the version it was shown; any other frame, a send
 * that did not leave the device, or silence for `GRANT_ANSWER_MS` is "Couldn't save". A later frame that lists the app still ends the wait, as the sheet then goes by itself.
 */
import type { AppGrantsFrame } from "@sylo/protocol/client/frames";

/** How long an Allow waits for the pod to say it kept the grant. */
export const GRANT_ANSWER_MS = 15_000;

export interface GrantAnswerState {
  readonly saving: boolean;
  readonly failed: boolean;
}

export interface GrantAnswer {
  /** Sends the grant with `send` (false: it did not leave the device) and waits for the answer. */
  begin(version: number, send: () => boolean): void;
  /** A grants frame came for the app named. */
  heard(app: string, grants: AppGrantsFrame["apps"]): void;
  /** Forget the wait and any failure (another app, or the view is gone). */
  clear(): void;
}

export function grantAnswer(change: (state: GrantAnswerState) => void, timeoutMs: number = GRANT_ANSWER_MS): GrantAnswer {
  let waiting: { readonly version: number; readonly timer: ReturnType<typeof setTimeout> } | undefined;
  const stop = (): void => {
    if (waiting !== undefined) clearTimeout(waiting.timer);
    waiting = undefined;
  };
  return {
    begin(version, send) {
      stop();
      if (!send()) {
        change({ saving: false, failed: true });
        return;
      }
      waiting = {
        version,
        timer: setTimeout(() => {
          waiting = undefined;
          change({ saving: false, failed: true });
        }, timeoutMs),
      };
      change({ saving: true, failed: false });
    },
    heard(app, grants) {
      if (waiting === undefined) return;
      const kept = grants.some((each) => each.app === app && each.version === waiting?.version);
      stop();
      change({ saving: false, failed: !kept });
    },
    clear() {
      stop();
      change({ saving: false, failed: false });
    },
  };
}

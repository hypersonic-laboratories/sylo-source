// The sealed view's parts put together for the service worker: the crypto core's instance of its own, the sessions that seal and open
// through it, and the window's pictures that sit behind them. The service worker hands this the link's frames and its way to write one.
import { type Environment, SyloCrypto } from "@sylo/crypto";
import type { DesiredView } from "@sylo/protocol/box/desired";
import { INPUT_QUIET_MS } from "@sylo/protocol/box/page-moves";
import { pageMovedWire, viewGoneWire } from "@sylo/protocol/box/view";
import type { BrokerLog } from "../../browser/src/broker/calls.ts";
import type { DebuggerCdp } from "./debugger-cdp.ts";
import { edgeHeadSource, type HeadSource, HeadWatch, PinnedHeads } from "./head-refresh.ts";
import { chromeStore, type LinkStore } from "./link.ts";
import type { Settings } from "./remote-config.ts";
import { chromeViewKeys } from "./view-keys.ts";
import { type ViewKeys, ViewSessions } from "./view-session.ts";
import { ScreencastViews, type ViewChannel } from "./views.ts";

export interface ViewWireOptions {
  readonly cdp: DebuggerCdp;
  readonly log: BrokerLog;
  /** The crypto core's module, compiled; none leaves views refused. */
  readonly module: WebAssembly.Module | undefined;
  readonly environment?: Environment;
  readonly keys?: ViewKeys;
  /** The edge's https origin from the build, where the account's heads are read. */
  readonly edgeOrigin: string;
  /** Where the pinned head is kept, and where the heads are read from; the storage of the extension and the edge's route unless a test says. */
  readonly store?: LinkStore;
  readonly headSource?: HeadSource;
  /** A web login is watching until this time, or none is: the popup says so (crypto objects spec, rule 287). */
  readonly watching?: (until: number | undefined) => void;
  /** The settings in force (remote-config.ts), for the pictures a view sends. */
  readonly settings?: () => Settings;
  now?(): number;
}

export interface ViewWire {
  readonly views: ScreencastViews;
  /** The account's pinned heads, which check a chain the cloud sends along with a call (a payment's approval); none while the core is not loaded. */
  readonly heads: PinnedHeads | undefined;
  /** A `view_msg` frame from the edge. */
  receive(text: string): void;
  /** The link to the edge was admitted: the newest head is read ahead of any view, and again every quarter hour while the link stays up. */
  admitted(): void;
  /**
   * The link to the edge is up and writes with `send`, or is gone for good (undefined): the views end with it. A connection that only closed is `suspend`. A
   * link that is up says nothing of the views paused before it: each ends by its own re-key or its own grace.
   */
  link(send: LinkWriter | undefined, ends?: boolean, moves?: boolean): void;
  /** The page of one of this browser's windows moved on by itself and settled `ago` ms ago: the edge is told, to an edge that reads it. Nothing of the page. */
  moved(window: string, ago: number): void;
  /** How much longer the person's hands must stay off their views before a page's move may be told, in ms (`INPUT_QUIET_MS` after their last input; 0 if they never touched one). */
  quiet(): number;
  /** The edge's desired views (`box_admitted.desired`, `box_desired`), applied as written: a view not listed closes, control is the listed holder's. */
  apply(views: readonly DesiredView[], seen?: readonly string[], held?: string | null): Promise<void>;
  /** The view the person holds control of now, none when Sylo does (read when a desired state arrives). */
  holding(): string | undefined;
  /** The views held now, which the edge is told when it admits the link (`box_admit`), so it ends the ones it no longer has and closes the rest. */
  kept(): string[];
  /**
   * The connection to the edge closed and may come back: the views stay paused for the session's ten minutes, with their tab, size and who holds the browser as they
   * were, and a device that made its channel again after the link is back goes on in the same view; the edge's desired state at the next admission says which still
   * stand. Nothing is written meanwhile.
   */
  suspend(): void;
}

/** What writes a frame to the link to the edge (false when it is down), and how many bytes it has taken that the socket has not sent on yet, when it says. */
export type LinkWriter = ((text: string) => boolean) & { readonly backlog?: () => number };

/** How much the link may hold unsent before the pictures wait for it: about two pictures of a page (a 1024-pixel JPEG at quality 60 and its base64). */
export const LINK_BACKLOG_BYTES = 256 * 1024;

export function wireViews(options: ViewWireOptions): ViewWire {
  const keys = options.keys ?? chromeViewKeys;
  let write: LinkWriter | undefined;
  /** Whether the edge on this link reads the note that a view ended here (its welcome said `sync`). */
  let tells = false;
  /** Whether the edge on this link reads the note that a window's page moved on (its welcome said `moves`). */
  let hears = false;
  let views: ScreencastViews | undefined;
  const crypto = options.module === undefined ? undefined : SyloCrypto.instantiate(options.module, { environment: options.environment ?? "production" });
  const heads =
    crypto === undefined
      ? undefined
      : new PinnedHeads({ store: options.store ?? chromeStore(), crypto, source: options.headSource ?? edgeHeadSource(options.edgeOrigin) });
  const watch = heads === undefined ? undefined : new HeadWatch(heads);
  const sessions =
    crypto === undefined || heads === undefined
      ? undefined
      : new ViewSessions({
          crypto,
          keys,
          heads,
          send: (text) => write?.(text) === true,
          opened: (view) => void views?.opened(view),
          input: (view, input) => void views?.input(view, input).catch(() => options.log("box.chrome", { step: "input_failed" })),
          failed: (view) => void views?.failed(view),
          ...(options.watching === undefined ? {} : { watching: options.watching }),
          now: options.now ?? (() => Date.now()),
          log: options.log,
        });
  const channel: ViewChannel | undefined =
    sessions === undefined
      ? undefined
      : {
          pinned: async () => (await keys.head()) !== undefined && (await keys.session()) !== undefined,
          expect: (view, run, grant) => sessions.expect(view, run, grant),
          forget: (view) => sessions.forget(view),
          send: (view, down) => sessions.send(view, down),
          congested: () => (write?.backlog?.() ?? 0) > LINK_BACKLOG_BYTES,
          listed: (view, fresh) => sessions.listed(view, fresh),
          ended: (view) => {
            if (tells) {
              write?.(viewGoneWire(view));
            }
          },
        };
  views = new ScreencastViews(options.cdp, channel, options.settings);
  return {
    views,
    heads,
    receive: (text) => sessions?.receive(text),
    admitted: () => watch?.admitted(),
    link: (send, ends = false, moves = false) => {
      write = send;
      tells = send !== undefined && ends;
      hears = send !== undefined && moves;
      if (send === undefined) {
        watch?.stop();
        sessions?.forgetAll();
        void views?.closeAll();
      }
    },
    kept: () => views?.kept() ?? [],
    holding: () => views?.holding(),
    apply: async (listed, seen, held) => void (await views?.apply(listed, seen, held)),
    moved: (window, ago) => {
      if (hears) {
        write?.(pageMovedWire(window, ago));
      }
    },
    quiet: () => Math.max(0, INPUT_QUIET_MS - (views?.quietFor() ?? Number.POSITIVE_INFINITY)),
    suspend: () => {
      write = undefined;
      tells = false;
      hears = false;
      watch?.stop();
      sessions?.suspend();
      views?.suspend();
    },
  };
}

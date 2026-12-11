// A browser's part in the person's connected accounts (client protocol, rules 1038 and 1039): it holds no key, so it neither adds an epoch nor opens
// a record. It lists what your Sylo says it holds, in the clear, and connects through the keys your Sylo holds for the browser's login.

import { t } from "@lingui/core/macro";
import { connectorOf } from "@sylo/connectors/catalogue-entry";
import type { ConnectionsHeldFrame } from "@sylo/protocol/client/frames";
import type { AccountEvent } from "../chat/store.ts";
import type { ConnectDevice, ConnectionView } from "./accounts.ts";

/** What this needs of the chat: the list your Sylo last told, and hearing it change. */
export interface HeldChat {
  readonly heldConnections: ConnectionsHeldFrame | undefined;
  onAccounts(listener: (event: AccountEvent) => void): () => void;
}

/** How long to wait for your Sylo to read the person's connections once, before the list says it couldn't be read. */
const LISTED_WAIT_MS = 20_000;

/** The provider id a connection is shown under when your Sylo has not read its app yet. */
export const UNREAD_PROVIDER = "unread";

/**
 * A view of a held connection: its connector and whether it lapsed, and nothing else. There is no address or level to show, so `held` says the
 * account is read-only here, and `label` only tells accounts of one connector apart.
 */
export function heldView(held: ConnectionsHeldFrame["connections"][number], index: number, label = t`Account`): ConnectionView {
  const provider = held.connector ?? UNREAD_PROVIDER;
  return {
    id: held.id,
    provider,
    providerName: connectorOf(provider)?.name ?? held.connector ?? t`Connected app`,
    label,
    level: "read",
    lapsed: held.lapsed === true,
    connectedAt: index,
    ...(held.backend === undefined ? {} : { backend: held.backend }),
    held: true,
  };
}

/**
 * The connect core's device in a browser: an epoch is your Sylo's to make sure of (it answers `no_current_epoch` when there is none), and the list
 * is the one your Sylo tells, waited for until it has read the person's connections.
 */
/** Each held connection as a view; accounts of one connector are numbered, in the order told, so a person can tell them apart. */
function viewsOf(frame: ConnectionsHeldFrame): ConnectionView[] {
  const keyOf = (held: ConnectionsHeldFrame["connections"][number]) => held.connector ?? UNREAD_PROVIDER;
  const totals = new Map<string, number>();
  for (const held of frame.connections) {
    totals.set(keyOf(held), (totals.get(keyOf(held)) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return frame.connections.map((held, index) => {
    const nth = (seen.get(keyOf(held)) ?? 0) + 1;
    seen.set(keyOf(held), nth);
    return heldView(held, index, (totals.get(keyOf(held)) ?? 1) > 1 ? t`Account ${nth}` : t`Account`);
  });
}

export function companionConnectDevice(chat: HeldChat, waitMs = LISTED_WAIT_MS): ConnectDevice {
  return {
    ensureEpoch: () => Promise.resolve(true),
    list: () => {
      const now = chat.heldConnections;
      if (now?.listed === true) {
        return Promise.resolve(viewsOf(now));
      }
      return new Promise<readonly ConnectionView[]>((resolve, reject) => {
        const stop = chat.onAccounts((event) => {
          if (event.kind === "connections_held" && event.held.listed) {
            done();
            resolve(viewsOf(event.held));
          }
        });
        const timer = setTimeout(() => {
          done();
          reject(new Error("your connections were not listed"));
        }, waitMs);
        function done(): void {
          clearTimeout(timer);
          stop();
        }
      });
    },
  };
}

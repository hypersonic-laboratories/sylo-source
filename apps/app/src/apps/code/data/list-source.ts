import type { Host } from "../model";

/**
 * The computers whose list the data plane's channel gives (it takes a send by session id), so the connection's own list is not mirrored for them. None where that channel is
 * not the source: the scripted host's.
 */
export function planeListHosts(hosts: readonly Pick<Host, "id" | "first">[], own: { readonly scripted: boolean }): ReadonlySet<string> {
  return new Set(own.scripted ? [] : hosts.filter((h) => h.first === true).map((h) => h.id));
}

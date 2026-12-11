// The box's own loopback as pages a tab may show: what a program on your Sylo's computer serves, a sign-in's return to it among them (the browser-box spec, rule 73).
import { HIDDEN_FRAGMENT, HIDDEN_QUERY } from "@sylo/protocol/box/observation";

const LOCAL_HOST = /^(?:localhost|.+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/iu;

/** Whether an address is on the box's own loopback, by its name. A public name that resolves there is no such address: Chrome's proxy script refuses it. */
export function isLocalAddress(address: string): boolean {
  return URL.canParse(address) && LOCAL_HOST.test(new URL(address).hostname.replace(/\.$/u, ""));
}

/**
 * A tab's address as a result reports it: a local page's without what follows its path. A sign-in's return is a local page, its code in the query, and a tab's
 * address reaches the model; the box's mask hides only a long code. A query stays with the page in the tab, so only the words the model reads lose it.
 */
export function withoutLocalDetail(address: string): string {
  if (!isLocalAddress(address)) {
    return address;
  }
  const url = new URL(address);
  return `${url.origin}${url.pathname}`;
}

/**
 * What a tab's address as the model reads it adds to `withoutLocalDetail`'s: a mark for each of a local page's query and fragment it left out, none of their text, so the
 * model doesn't look for a query the page did get. Only the words a result writes carry it; the tab keeps the address without it, which is what is opened again.
 */
export function hiddenLocalDetail(address: string): string {
  if (!isLocalAddress(address)) {
    return "";
  }
  const url = new URL(address);
  return `${url.search === "" ? "" : HIDDEN_QUERY}${url.hash === "" ? "" : HIDDEN_FRAGMENT}`;
}

/**
 * A tab's title as a result writes it: Chrome names a page with no title of its own by its address (with no `http://`, query and fragment included), so a title that
 * reads as the local page's own address is cut where the address is and marked as `hiddenLocalDetail` marks it. Any other title, a page's anywhere else, is as it is.
 */
export function localTitle(title: string, address: string): string {
  const page = withoutLocalDetail(address);
  const named = isLocalAddress(page) ? [title, `http://${title}`].find((each) => isLocalAddress(each) && withoutLocalDetail(each) === page) : undefined;
  if (named === undefined) {
    return title;
  }
  const cut = Math.min(...[title.indexOf("?"), title.indexOf("#"), title.length].filter((at) => at >= 0));
  return `${title.slice(0, cut)}${hiddenLocalDetail(named)}`;
}

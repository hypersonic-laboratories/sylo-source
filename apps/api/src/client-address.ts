// The address a request came from, which the limits on sign-in codes, pairing (backend API spec, rule 127) and code checks count by. A header
// counts only where the deployment names one that a front door writes on every request: one nobody overwrites is the asker's to choose.
import { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import type { Context } from "hono";
import type { Deployment } from "./config.ts";

/** The header Railway's proxy writes the requester's address into, on every request it passes on: what staging and production read unless set. */
export const PROXY_ADDRESS_HEADER = "x-real-ip";

// An IPv4-mapped address as the URL parser writes every IPv6 address: compressed, lower case, the IPv4 part as two hex groups.
const MAPPED_IPV4 = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/;

/**
 * The header the requester's address is read from, from `CLIENT_ADDRESS_HEADER`: unset, Railway's on staging and production and none anywhere else;
 * empty, none; a name, that header, in lower case. None means the connection's own address.
 */
export function clientAddressHeaderOf(deployment: Deployment, variable: string | undefined): string | undefined {
  if (variable === undefined) {
    return deployment === "staging" || deployment === "production" ? PROXY_ADDRESS_HEADER : undefined;
  }
  return variable === "" ? undefined : variable.toLowerCase();
}

/**
 * The requester's address: the named header's where it came exactly once holding one IP address with no zone, and the connection's otherwise. Absent,
 * repeated or anything else, it falls back to the connection and never to no address at all, which would let an asker leave every count by leaving it out.
 */
export function requesterAddress(
  header: string | undefined,
  valuesOf: (name: string) => readonly string[] | undefined,
  connection: string | undefined,
): string | undefined {
  const sent = header === undefined ? undefined : valuesOf(header);
  const named = sent?.length === 1 ? addressOf(sent[0] ?? "") : undefined;
  // The socket gives a link-local peer's zone, which says which interface it came in on, not who it is.
  return named ?? (connection === undefined ? undefined : addressOf(connection.split("%", 1)[0] ?? ""));
}

/** The requester's address for a sign-in or billing route. Hono joins a repeated header's values with commas, which no address holds. */
export function requesterAddressOf(c: Context, header: string | undefined): string | undefined {
  return requesterAddress(
    header,
    (name) => {
      const value = c.req.header(name);
      return value === undefined ? undefined : [value];
    },
    connectionOf(c),
  );
}

// The Node adapter hands each request's own socket to the app beside it; a request made in memory, as `app.request` makes one, has none.
function connectionOf(c: Context): string | undefined {
  const env: unknown = c.env;
  const incoming = typeof env === "object" && env !== null && "incoming" in env ? env.incoming : undefined;
  return incoming instanceof IncomingMessage ? incoming.socket.remoteAddress : undefined;
}

/**
 * One IP address in one spelling, so a respelling is never another source: IPv6 as the URL parser writes it, and an IPv4-mapped one in either form
 * (`::ffff:192.0.2.1`, as a socket listening on `::` gives every IPv4 peer, or `::ffff:c000:201`) as plain IPv4, one asker's and not the `::/64`'s.
 */
function addressOf(text: string): string | undefined {
  const value = text.trim();
  // A front door never writes a zone (`fe80::1%eth0`), and `sourceKey` can't group one, so a /64 would be as many sources as zones named.
  const kind = value.includes("%") ? 0 : isIP(value);
  if (kind !== 6) {
    return kind === 4 ? value : undefined;
  }
  let canonical: string;
  try {
    canonical = new URL(`http://[${value}]/`).hostname.slice(1, -1);
  } catch {
    return undefined;
  }
  const [, high, low] = canonical.match(MAPPED_IPV4) ?? [];
  if (high === undefined || low === undefined) {
    return canonical;
  }
  const [h, l] = [Number.parseInt(high, 16), Number.parseInt(low, 16)];
  return `${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`;
}

/**
 * What a source is counted by: an IPv4 address as it is, an IPv6 one by its /64, since one customer holds a whole /64 and each address in it is free.
 * Anything that is not an address is counted as written.
 */
export function sourceKey(source: string): string {
  const trimmed = source.trim().toLowerCase();
  if (!trimmed.includes(":")) {
    return trimmed;
  }
  const [head = "", tail] = trimmed.split("::");
  const front = head === "" ? [] : head.split(":");
  const back = tail === undefined || tail === "" ? [] : tail.split(":");
  const groups = tail === undefined ? front : [...front, ...Array.from({ length: Math.max(0, 8 - front.length - back.length) }, () => "0"), ...back];
  if (groups.length !== 8 || !groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) {
    return trimmed;
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

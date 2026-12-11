// Which hosts the guarded fetch may reach. With no DNS to ask, a host is judged by how it's written: an IP literal by its address, a name by its
// suffix. A public name whose DNS answer is a private address passes here; only the network the platform fetches through can stop that.

export type HostProblem = "address_not_allowed" | "host_not_allowed";

// Every IPv4 block that isn't public unicast: IANA's special-purpose registry, multicast and the reserved 240/4.
const NON_PUBLIC_IPV4 = [
  ["0.0.0.0", 8], // this network, 0.0.0.0 included
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, where cloud metadata services listen
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // retired 6to4 relays
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, 255.255.255.255 included
] as const;

// Names that resolve only on the host or its own network.
const LOCAL_SUFFIXES = ["localhost", "local", "internal", "home.arpa"] as const;

/** Why a URL's hostname may not be fetched, or undefined when it may. The URL parser has already lowercased it and written IPv4 as dotted decimal. */
export function hostProblem(hostname: string): HostProblem | undefined {
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    const groups = parseIpv6(hostname.slice(1, -1));
    return groups !== undefined && isPublicIpv6(groups) ? undefined : "address_not_allowed";
  }
  // A resolver reads `localhost.` and `localhost` alike.
  const name = hostname.replace(/\.+$/, "");
  if (endsInNumber(name)) {
    const address = parseIpv4(name);
    return address !== undefined && isPublicIpv4(address) ? undefined : "address_not_allowed";
  }
  return isPublicName(name) ? undefined : "host_not_allowed";
}

function isPublicName(name: string): boolean {
  // A single label could be completed by the host's search domains, onto its own network.
  if (!name.includes(".")) {
    return false;
  }
  return !LOCAL_SUFFIXES.some((suffix) => name === suffix || name.endsWith(`.${suffix}`));
}

export function isPublicIpv4(address: number): boolean {
  return !NON_PUBLIC_IPV4.some(([base, prefix]) => {
    const block = parseDottedQuad(base) ?? 0;
    const size = 2 ** (32 - prefix);
    return Math.floor(address / size) === Math.floor(block / size);
  });
}

/** `groups` are an IPv6 address's eight 16-bit groups. Only 2000::/3 is global unicast; IPv4 carried inside is judged as IPv4. */
export function isPublicIpv6(groups: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  const embedded = g6 * 0x10000 + g7;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPublicIpv4(embedded); // ::ffff:0:0/96, IPv4-mapped
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPublicIpv4(embedded); // 64:ff9b::/96, NAT64's well-known prefix
  }
  if ((g0 & 0xe000) !== 0x2000) {
    return false; // ::, ::1, IPv4-compatible, unique local, link-local, site-local, multicast and the rest
  }
  const special =
    (g0 === 0x2001 && g1 < 0x200) || // IETF protocol assignments, Teredo included
    (g0 === 0x2001 && g1 === 0xdb8) || // documentation
    g0 === 0x2002 || // retired 6to4, which can carry any IPv4 address
    (g0 === 0x3fff && g1 < 0x1000); // documentation
  return !special;
}

// The URL standard's "ends in a number" test: a host whose last label is numeric is an IPv4 address, or no host at all.
function endsInNumber(name: string): boolean {
  const last = name.slice(name.lastIndexOf(".") + 1);
  return /^[0-9]+$/.test(last) || /^0x[0-9a-f]*$/i.test(last);
}

/**
 * IPv4 as the URL standard reads a host, short and numeric forms included: `127.1`, `2130706433`, `0x7f.1`, octal `0177.0.0.1`. URL parsers
 * already rewrite these as dotted decimal; reading them again here keeps the check from depending on that.
 */
export function parseIpv4(name: string): number | undefined {
  const parts = name.split(".");
  if (parts.length > 4) {
    return undefined;
  }
  const numbers: number[] = [];
  for (const part of parts) {
    const value = parseIpv4Number(part);
    if (value === undefined) {
      return undefined;
    }
    numbers.push(value);
  }
  const last = numbers.pop() ?? 0;
  if (numbers.some((value) => value > 255) || last >= 256 ** (5 - parts.length)) {
    return undefined;
  }
  return numbers.reduce((address, value, index) => address + value * 256 ** (3 - index), last);
}

function parseIpv4Number(part: string): number | undefined {
  if (/^0x[0-9a-f]*$/i.test(part)) {
    return part.length === 2 ? 0 : Number.parseInt(part.slice(2), 16);
  }
  if (/^0[0-7]+$/.test(part)) {
    return Number.parseInt(part.slice(1), 8);
  }
  return /^(?:0|[1-9][0-9]*)$/.test(part) ? Number.parseInt(part, 10) : undefined;
}

function parseDottedQuad(text: string): number | undefined {
  const octets = text.split(".");
  if (octets.length !== 4 || !octets.every((octet) => /^(?:0|[1-9][0-9]{0,2})$/.test(octet) && Number(octet) <= 255)) {
    return undefined;
  }
  return octets.reduce((address, octet) => address * 256 + Number(octet), 0);
}

/** An IPv6 literal, without its brackets, as eight 16-bit groups: hex groups, at most one `::`, and an optional dotted IPv4 tail. */
export function parseIpv6(literal: string): readonly number[] | undefined {
  const halves = literal.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const [first = "", second] = halves;
  const head = parseGroups(first, second === undefined);
  const tail = second === undefined ? [] : parseGroups(second, true);
  if (head === undefined || tail === undefined) {
    return undefined;
  }
  if (second === undefined) {
    return head.length === 8 ? head : undefined;
  }
  const missing = 8 - head.length - tail.length;
  return missing >= 1 ? [...head, ...Array.from({ length: missing }, () => 0), ...tail] : undefined;
}

// Colon-separated hex groups; when `last` is set, the final one may be a dotted IPv4 address standing for two groups.
function parseGroups(text: string, last: boolean): number[] | undefined {
  if (text === "") {
    return [];
  }
  const parts = text.split(":");
  const groups: number[] = [];
  for (const [index, part] of parts.entries()) {
    const ipv4 = last && index === parts.length - 1 && part.includes(".") ? parseDottedQuad(part) : undefined;
    if (ipv4 !== undefined) {
      groups.push(Math.floor(ipv4 / 0x10000), ipv4 % 0x10000);
    } else if (/^[0-9a-f]{1,4}$/i.test(part)) {
      groups.push(Number.parseInt(part, 16));
    } else {
      return undefined;
    }
  }
  return groups;
}

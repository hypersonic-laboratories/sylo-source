// The front door's Caddyfile: one address, its certificate, and the edge and the backend behind it by path. Paths go through as they came, as
// request proofs sign them and the backend routes only targets exactly as signed. Written at each start; nothing in it is secret.
import { PORTS, VOLUME } from "./layout.ts";
import type { Address, Certificates } from "./variables.ts";

/**
 * The edge's paths a server serves (apps/edge/src/main.ts `route`): its connection, its own routes of the backend API spec (`edge_place`,
 * `edge_purge`, `edge_cancel`, `edge_heads`), the connectors' callback, the map, and the route the server proves its identity on (crypto objects
 * spec, rule 370), that one path exactly: nothing else under `/.well-known/` is the edge's. Everything else, `/health` among it, is the backend's.
 * Left out: the dev and trace routes, the phone line's and Slack's webhooks, which a server of a person's own never runs; and the site icons
 * (`/v1/favicon`), which only the web build asks, where only a phone can be pinned to such a server yet: each ask fetches from the server's address.
 *
 * Caddy answers an ACME challenge (`/.well-known/acme-challenge/<token>`, on port 80) itself, before any route here, while its order waits for one; any
 * other time that path, which no pattern here matches, reaches the backend, which answers 404.
 *
 * How Caddy 2.11's `path` matcher reads a request (its documentation, "Request matchers", path): it decodes the path's percent-escapes and resolves
 * its dot segments before it compares, collapses repeated slashes (no pattern here has two), ignores case, and treats slashes as significant (`/home/*`
 * takes `/home/x` and never `/home`). Only the choice of service is made on that cleaned path: `reverse_proxy` sends each service the request's
 * target as it came, which the request proofs sign. So an edge path followed by `../dev/x`, by `%2e%2e/dev/x` or by `..%2f..%2fdev` reads as `/dev/...`,
 * no edge path, and reaches the backend as sent, which refuses it (400), as it does `/connect/`; `//connect` and `/CONNECT` read as `/connect` and reach
 * the edge as sent, which routes neither (404). The edge refuses its dev routes on a standalone server whatever reaches it (trials.ts, frontdoor, paths).
 */
export const EDGE_PATHS: readonly string[] = [
  "/connect",
  "/view",
  "/home/*",
  "/oauth/callback",
  "/oauth/client.json",
  "/v1/map/*",
  "/v1/place",
  "/v1/purge/*",
  "/v1/cancel/*",
  "/v1/heads/*",
  "/.well-known/sylo-server",
];

export interface FrontDoorInput {
  readonly address: Address;
  readonly certificates: Certificates;
  /** How often certificates are checked for renewal, such as `10m`. */
  readonly renewInterval: string;
}

/**
 * Let's Encrypt issues for an IP address only under its short-lived profile (six days); a name keeps the default profile's 90 days, which leaves
 * a month to notice a renewal that keeps failing.
 */
export function profileFor(address: Address): string | undefined {
  return address.kind === "name" ? undefined : "shortlived";
}

function issuer(input: FrontDoorInput): string {
  if (input.certificates.kind === "internal") {
    return "\ttls internal";
  }
  const profile = profileFor(input.address);
  const lines = [
    "\ttls {",
    "\t\tissuer acme {",
    `\t\t\tdir ${input.certificates.directory}`,
    ...(profile === undefined ? [] : [`\t\t\tprofile ${profile}`]),
    ...(input.certificates.trustedRoot === undefined ? [] : [`\t\t\ttrusted_roots ${input.certificates.trustedRoot}`]),
    "\t\t}",
    "\t}",
  ];
  return lines.join("\n");
}

const SAFE = /^[A-Za-z0-9.:/_-]+$/;

/** The Caddyfile. Each value written into it was checked by `readSettings`; this refuses anything that could end a token all the same. */
export function caddyfile(input: FrontDoorInput): string {
  const values = [input.address.host, input.renewInterval, ...(input.certificates.kind === "acme" ? [input.certificates.directory] : [])];
  if (input.certificates.kind === "acme" && input.certificates.trustedRoot !== undefined) {
    values.push(input.certificates.trustedRoot);
  }
  if (values.some((value) => !SAFE.test(value))) {
    throw new Error("a value the Caddyfile can't hold as one token");
  }
  const site = input.address.kind === "ipv6" ? `[${input.address.host}]` : input.address.host;
  const backend = `127.0.0.1:${PORTS.backend}`;
  const edge = `127.0.0.1:${PORTS.edge}`;
  return `# A Sylo server's front door (apps/selfhost). Written at each start.
{
	# Nothing listens on loopback that the edge's outbound network could reach.
	admin off
	persist_config off
	storage file_system ${VOLUME.caddy}
	# A client sends no server name to an IP address (RFC 6066), and behind Docker's port proxy the address it reached isn't the container's own.
	default_sni ${input.address.host}
	renewal_window_ratio 0.5
	renew_interval ${input.renewInterval}${input.certificates.kind === "internal" ? "\n\tskip_install_trust" : ""}
	servers {
		protocols h1 h2
	}
}

https://${site} {
${issuer(input)}

	@edge path ${EDGE_PATHS.join(" ")}
	# The edge counts /v1/place, the tunnel's route and the proof's per source by CF-Connecting-IP, overwritten here on every request: no client chooses it.
	handle @edge {
		reverse_proxy ${edge} {
			header_up X-Real-IP {remote_host}
			header_up CF-Connecting-IP {remote_host}
			header_up -Forwarded
		}
	}
	# The backend counts sign-in codes and joiners by X-Real-IP: the front door overwrites it on every request, so a client never chooses it. Caddy
	# writes X-Forwarded-For itself for a client it doesn't trust, and passes on the asker's Forwarded and CF-Connecting-IP, which are dropped.
	handle {
		reverse_proxy ${backend} {
			header_up X-Real-IP {remote_host}
			header_up -CF-Connecting-IP
			header_up -Forwarded
		}
	}
}
`;
}

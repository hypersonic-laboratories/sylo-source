/**
 * A saved login's site, as its own icon: the site's touch icon, else its favicon, fetched by this device straight from the site itself (never through
 * Sylo's servers or an icon service, which would learn the person's list of sites), on the letter disc's circle; until one loads, and where a site
 * has none, the letter disc (ui/LetterDisc). Used for the Vault's logins and for a reply's source chips (`faviconOnly`): the sites a reply cites
 * are asked for their own favicon, from this device, and nothing else; every other place the sites your Sylo visits show keeps its letters.
 *
 *   <SiteIcon domain="netflix.com" size={40} />
 *
 * The web build's content policy loads no picture from another address (public/_headers, img-src), so a source chip there asks Sylo's own edge for the
 * favicon (`webIconAddress`), which fetches it from the site; the Vault's logins keep their letters on the web, as that would tell the edge the person's list of sites.
 * A site that has neither picture is remembered for the session, so a long list asks it once.
 */
import { Image } from "expo-image";
import { memo, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { buildSettings } from "@/core/config/build-settings";
import { endpointsFor } from "@/core/config/endpoints";
import { isPinned, pinnedEdge } from "@/core/server/pinned";
import { useTheme, type ViewStyleProp } from "@/design";
import { LetterDisc } from "@/ui";

/** The pictures a site is asked for, best first: the touch icon is square and large, the favicon is what every site has. */
export function iconAddresses(domain: string, faviconOnly = false): readonly string[] {
  const host = iconHost(domain);
  if (host === undefined) return [];
  return faviconOnly ? [`https://${host}/favicon.ico`] : [`https://${host}/apple-touch-icon.png`, `https://${host}/favicon.ico`];
}

/** The edge's favicon route for a site on the web build, or none for what is not a public host name (the edge refuses the same). */
export function webIconAddress(domain: string, edgeOrigin: string): string | undefined {
  const host = iconHost(domain);
  return host === undefined ? undefined : `${edgeOrigin}/v1/favicon?host=${host}`;
}

function edgeOriginOfWeb(): string | undefined {
  // a pinned install asks its own server's edge which sites a chat cited, never ours
  if (isPinned()) {
    return pinnedEdge();
  }
  try {
    return endpointsFor(buildSettings(), "web").edgeOrigin;
  } catch {
    return undefined;
  }
}

/** A host name to ask, or none for what is not one (an address with a path, a port, spaces, an IP literal's brackets). */
export function iconHost(domain: string): string | undefined {
  const host = domain
    .trim()
    .toLowerCase()
    .replace(/^www\./u, "");
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u.test(host)) return undefined;
  if (/^\d+(?:\.\d+){3}$/u.test(host)) return undefined;
  // a public name only: a two-letter top level at least, and never a name of the local network (a printer, a NAS), which this would reach from the phone
  const top = host.slice(host.lastIndexOf(".") + 1);
  if (top.length < 2 || /^\d+$/u.test(top) || LOCAL.some((suffix) => host.endsWith(suffix))) return undefined;
  return host;
}

/** Names of a local network, as suffixes (a printer, a NAS, a router): never asked, as that would reach them from the phone. */
const LOCAL = [
  ".local",
  ".lan",
  ".internal",
  ".intranet",
  ".home",
  ".home.arpa",
  ".localhost",
  ".localdomain",
  ".corp",
  ".test",
  ".invalid",
  ".example",
] as const;

/** How far down its list each host has got this session (a picture that failed is not asked again). */
const tried = new Map<string, number>();

/** Where a picture is asked: the site itself on a device, the edge's route on the web build (a source chip only). */
export function iconSources(domain: string, faviconOnly: boolean): readonly string[] {
  return Platform.OS === "web" ? webAddresses(domain, faviconOnly) : iconAddresses(domain, faviconOnly);
}

function webAddresses(domain: string, faviconOnly: boolean): readonly string[] {
  const origin = faviconOnly ? edgeOriginOfWeb() : undefined;
  const address = origin === undefined ? undefined : webIconAddress(domain, origin);
  return address === undefined ? [] : [address];
}

/** `faviconOnly` asks the favicon alone (a source chip: small, and one request to the site instead of two). */
type SiteIconProps = { domain: string; size?: number; style?: ViewStyleProp; faviconOnly?: boolean };

/** Keyed by the host: a site typed into Add starts its own list again rather than carrying the last one's place. */
export const SiteIcon = memo(function SiteIcon(props: SiteIconProps) {
  return <Icon key={`${iconHost(props.domain) ?? props.domain}${props.faviconOnly ? "#f" : ""}`} {...props} />;
});

function Icon({ domain, size = 40, style, faviconOnly = false }: SiteIconProps) {
  const { colors } = useTheme();
  const addresses = iconSources(domain, faviconOnly);
  const host = `${iconHost(domain) ?? domain}${faviconOnly ? "#f" : ""}`;
  const [at, setAt] = useState(() => tried.get(host) ?? 0);
  const [loaded, setLoaded] = useState(false);
  const source = addresses[at];
  const touch = !faviconOnly && at === 0;
  // the favicon is small and often has no ground of its own: drawn smaller, on a light disc that keeps a dark mark readable in dark mode
  const inner = touch ? size : Math.round(size * 0.6);
  return (
    <View style={[{ width: size, height: size }, style]} accessible={false} importantForAccessibility="no-hide-descendants">
      {loaded ? null : <LetterDisc domain={domain} size={size} />}
      {source ? (
        <View
          style={[
            StyleSheet.absoluteFill,
            styles.disc,
            { borderRadius: size / 2, backgroundColor: loaded ? "#FFFFFF" : "transparent" },
            loaded && { boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` },
          ]}
        >
          <Image
            key={source}
            source={{ uri: source }}
            style={{ width: inner, height: inner, borderRadius: touch ? size / 2 : 0, opacity: loaded ? 1 : 0 }}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={0}
            recyclingKey={source}
            onLoad={() => setLoaded(true)}
            onError={() => {
              const next = at + 1;
              tried.set(host, next);
              setLoaded(false);
              setAt(next);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  disc: { overflow: "hidden", alignItems: "center", justifyContent: "center" },
});

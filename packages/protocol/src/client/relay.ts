// A TURN relay a device reaches a media stream through (client protocol, rules 339 and 721): a browser task's view and a phone call's listen-in
// both hand one out, TURN only, so the stream never reaches the device directly. Shared by the frames that carry one.
import * as z from "zod";

/** The most relay servers an offer names, and the most addresses each has (rules 339 and 721). */
export const MAX_RELAYS = 4;

const RELAY_URL = /^turns?:([A-Za-z0-9.-]{1,253})(?::([1-9][0-9]{0,4}))?(?:\?transport=(?:udp|tcp))?$/;
const RELAY_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const RELAY_SECRET = /^[\x21-\x7e]{1,256}$/;
const relayUrl = z
  .string()
  .max(254)
  .refine((url) => relayHostFits(RELAY_URL.exec(url)), "a TURN address");

// A relay's host of labels and its port, when it has one, within their bounds; a typed null, since `exec` finds no match on most text.
function relayHostFits(match: RegExpExecArray | null): boolean {
  const [host, port] = [match?.[1], match?.[2]];
  return (host?.split(".").every((label) => RELAY_LABEL.test(label)) ?? false) && (port === undefined || Number(port) <= 65_535);
}

/** One relay server of an offer's `ice`: its TURN addresses, none repeated, and the credential that viewer alone holds. */
export const relayServerSchema = z.strictObject({
  urls: z
    .array(relayUrl)
    .min(1)
    .max(MAX_RELAYS)
    .refine((urls) => new Set(urls).size === urls.length, "no address repeated"),
  username: z.string().regex(RELAY_SECRET),
  credential: z.string().regex(RELAY_SECRET),
});

export type RelayServer = z.infer<typeof relayServerSchema>;

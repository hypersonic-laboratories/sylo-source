/**
 * The sample store (./connectors) as the connect screens read it: Gmail and Outlook, one sample account each, the sign-in a beat long.
 * Only the sample-data build shows this; ./use-connectors wires it.
 */
import type { ConnectAttempt, EmailConnection, EmailProvider } from "./connectors";
import { lookOf } from "./look";
import { type ConnectorProvider, type ConnectorsState, LEVELS } from "./source";
import { tellEnd } from "./view";

export const SAMPLE_PROVIDERS: readonly ConnectorProvider[] = [
  { id: "gmail", name: "Gmail", levels: LEVELS, revokes: true, mail: true },
  { id: "outlook", name: "Outlook", levels: LEVELS, revokes: true, mail: true },
];

const ID = "sample-";

/** The sample account's id for a provider, and back. */
export const sampleId = (provider: EmailProvider): string => `${ID}${provider}`;
export function sampleProvider(id: string): EmailProvider | undefined {
  const provider = id.startsWith(ID) ? id.slice(ID.length) : id;
  return provider === "gmail" || provider === "outlook" ? provider : undefined;
}

export function sampleState(store: { connections: Partial<Record<EmailProvider, EmailConnection>>; attempt: ConnectAttempt | null }): ConnectorsState {
  const accounts = SAMPLE_PROVIDERS.flatMap((provider) => {
    const connection = store.connections[provider.id as EmailProvider];
    if (!connection) return [];
    const level = [...LEVELS].reverse().find((l) => connection.levels.includes(l)) ?? "read";
    return [
      {
        id: sampleId(connection.provider),
        provider: provider.id,
        providerName: provider.name,
        label: connection.account,
        level,
        lapsed: false,
        connectedAt: connection.connectedAt,
      },
    ];
  });
  const { attempt } = store;
  const under = attempt?.phase === "signing-in" || attempt?.phase === "connecting";
  const ended: ConnectorsState["ended"] =
    attempt && !under
      ? { provider: attempt.provider, end: attempt.phase === "cancelled" ? { kind: "cancelled" } : { kind: "failed", code: "unavailable" } }
      : undefined;
  const name = SAMPLE_PROVIDERS.find((p) => p.id === ended?.provider)?.name ?? "";
  return {
    status: "ready",
    providers: SAMPLE_PROVIDERS,
    accounts,
    attempt: attempt && under ? { provider: attempt.provider, phase: attempt.phase === "signing-in" ? "consent" : "connecting" } : undefined,
    ended,
    removals: {},
    // the store keeps how its last sign-in ended: that is what there is to tell
    told: ended ? tellEnd(name, ended.end, lookOf(ended.provider, name).company).words : undefined,
  };
}

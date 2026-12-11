/**
 * The row of an app on Settings → Connectors, whichever list it comes from and whichever tab shows it: the build's own connectors, the catalogue's, an
 * account's. One component, so an app reads the same everywhere (its plate, its name, its state). What it says is the view's (`ConnectRowView`).
 */
import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { ProviderRow } from "@/features/onboarding/connect/ProviderRow";
import { connectIntent, useConnectorsSource } from "@/features/onboarding/connect/use-connectors";
import type { ConnectRowView } from "@/features/onboarding/connect/view";
import { useAgentName } from "@/state/onboarding";

/** Opens a connector's detail: its accounts, and a way to connect another. A param, so a reload of the page stays on it. */
export function openConnector(provider: string): void {
  router.push({ pathname: "/settings/connector", params: { provider } } as unknown as Href);
}

/** Starts a connection: the sheet asks what your Sylo may do, and its Continue connects. */
export function connectProvider(provider: string): void {
  connectIntent.set({ provider });
  router.push("/settings/connect-sheet" as Href);
}

export function ConnectorRow({ row }: { row: ConnectRowView }) {
  const name = useAgentName();
  const source = useConnectorsSource();
  const connectHint = t`Asks what ${name} may do, then opens the sign-in`;
  // a wait that has been quiet for about a minute: it ends first (and the edge is told), then the sheet asks again
  const again = () => {
    source.cancel();
    connectProvider(row.provider);
  };
  return (
    <ProviderRow
      provider={row.provider}
      name={row.name}
      title={row.title}
      line={row.line}
      lineKey={row.lineKey}
      tone={row.tone}
      state={row.state}
      action={row.action}
      label={row.label}
      hint={row.action === "View" ? t`Opens its accounts, and a way to connect another` : connectHint}
      onConnect={() => (row.action === "View" ? openConnector(row.provider) : row.state === "waiting" ? undefined : connectProvider(row.provider))}
      {...(row.cancel ? { onCancel: () => source.cancel() } : {})}
      {...(row.again ? { onAgain: again } : {})}
    />
  );
}

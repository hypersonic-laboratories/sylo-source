/**
 * Connected accounts was the plain page that connected and removed accounts before the Connectors screen did (Settings → Connectors,
 * src/features/settings/ConnectorsScreen.tsx). A link kept to it lands there.
 */
import { type Href, Redirect } from "expo-router";

export default function ConnectedAccountsRoute() {
  return <Redirect href={"/settings/connectors" as Href} />;
}

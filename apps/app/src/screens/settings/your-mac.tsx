/** Your Mac moved into Devices: an old link or address leads there. */
import { type Href, Redirect } from "expo-router";

export default function YourMac() {
  return <Redirect href={"/settings/devices" as Href} />;
}

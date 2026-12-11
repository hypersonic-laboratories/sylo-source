/** Name moved into Customize (src/features/sylo/customize): a link kept to the old page lands there. */
import { type Href, Redirect } from "expo-router";

export default function SyloNameRoute() {
  return <Redirect href={"/sylo?section=customize" as Href} />;
}

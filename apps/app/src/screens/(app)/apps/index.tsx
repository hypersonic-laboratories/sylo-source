/** `/apps` with no app in the address: a pod app's screen is `/apps/<id>`, so the bare route returns to the chat rather than drawing an app called `undefined`. */
import { Redirect } from "expo-router";

export default function PodAppsIndex() {
  return <Redirect href="/chat" />;
}

import type { ChatSession, Step } from "@sylo/protocol/client/session";

/** The built-in apps' places when your Sylo keeps no record yet (the apps spec, rules 4 and 5), for the first change this client writes. */
const DEFAULT_APPS = [
  { app: "chat", place: "tab" },
  { app: "ideas", place: "tab" },
  { app: "feed", place: "tab" },
  { app: "tasks", place: "tab" },
  { app: "library", place: "tab" },
  { app: "mepedia", place: "sidebar" },
] as const;

/** `/apps add <app>`: the app listed in the sidebar, after the record your Sylo keeps (or the built-in apps' own places), as a full device's add does. */
export function appsAddStep(session: ChatSession, app: string): Step | string {
  const held = session.appsView?.apps ?? DEFAULT_APPS;
  if (held.some((entry) => entry.app === app)) {
    return `${app} is already in the apps`;
  }
  return session.setApps({ apps: [...held.map((entry) => ({ ...entry })), { app, place: "sidebar" }] });
}

/**
 * What the app card of a task that is making an app says (client protocol, rule 172, capability `run_app`): the app's name and where it stands. Pure, so the card is
 * tested without a screen. The card is drawn in place of the task's chip (./started.ts, ./AppCard.tsx).
 *
 *   const card = appCardOf(started.app, started.title, podAppById(started.app.id)?.name)
 */
import type { RunApp } from "@sylo/protocol/client/frames";

export type AppCard = {
  /** The app's name: the installed app's own, else its id spoken as words, else the task's title. */
  readonly name: string;
  readonly state: RunApp["state"];
  /** One line of why it failed, as the server wrote it. */
  readonly why?: string;
  /** The app's address once it is installed (`/apps/<id>`); none while it is being made or when it failed, which open the task. */
  readonly open?: string;
};

/** "habit-tracker" as "Habit tracker": a name for an app that is not installed yet, so its draft's card still has one. */
export function spoken(id: string): string {
  const words = id
    .replace(/^a-/u, "")
    .replace(/[._-]+/gu, " ")
    .trim();
  return words === "" ? "" : words.charAt(0).toUpperCase() + words.slice(1);
}

export function appCardOf(app: RunApp, title: string, installedName?: string): AppCard {
  const name = installedName ?? (app.id === undefined ? "" : spoken(app.id));
  return {
    name: name === "" ? title : name,
    state: app.state,
    ...(app.why === undefined ? null : { why: app.why }),
    ...(app.state === "installed" && app.id !== undefined ? { open: `/apps/${app.id}` } : null),
  };
}

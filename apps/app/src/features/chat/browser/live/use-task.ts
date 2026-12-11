/** A browser task as this device has seen it (core/browser/tasks.ts), re-read when it changes: the sites it reached and the words it said. */
import { useSyncExternalStore } from "react";

// relative: the app's tests run this without the bundler's `@/` paths
import type { BrowserTask, BrowserTasks } from "../../../../core/browser/tasks";
import { liveBrowser } from "./live";

const NONE = () => () => undefined;

/** Dev states only: the tasks a dev state keeps in place of a linked chat's (the dev states have no chat behind them). */
let devTasks: BrowserTasks | undefined;
export function setDevBrowserTasks(tasks: BrowserTasks | undefined) {
  if (__DEV__) devTasks = tasks;
}

/** The tasks this device follows: the linked chat's, else (dev states only) the dev state's. */
export function browserTasksNow(): BrowserTasks | undefined {
  return liveBrowser()?.tasks ?? (__DEV__ ? devTasks : undefined);
}

export function useBrowserTask(runId: string | undefined): BrowserTask | undefined {
  const tasks = browserTasksNow();
  return useSyncExternalStore(
    tasks ? tasks.subscribe.bind(tasks) : NONE,
    () => (tasks && runId !== undefined ? tasks.get(runId) : undefined),
    () => undefined,
  );
}

/** Dev states only: the chat reads as a browser's web login (the dev states have no linked chat behind them). */
let devCompanion = false;
export function setDevCompanion(companion: boolean) {
  if (__DEV__) devCompanion = companion;
}

/** Whether the linked chat is a browser's web login, which holds no key (client protocol, rule 253). */
export function onCompanion(): boolean {
  return (__DEV__ && devCompanion) || liveBrowser()?.chat?.getSnapshot().isCompanion === true;
}

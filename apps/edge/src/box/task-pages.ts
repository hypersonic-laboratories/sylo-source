// The last address each task's page showed, kept sealed in the person's records by run id so a window opened again after a restart of the object shows it
// (`BrowserTasks.reopenWindow`). Only a live run has one: a put that lands after its run ended, and a record left by a run whose end was never seen, both go.
import type { CheckpointStore } from "@sylo/loop/store";

/** Where a task's page is kept: the checkpoint store, which can say the keys under a prefix (run ids alone). */
export type TaskPageStore = Pick<CheckpointStore, "put" | "get" | "delete"> & { keys(prefix: string): string[] };

export const TASK_PAGE = "task-page:";

/** Keeps `url` for the run while `live()` says it runs, and takes it away again if the run ended while the put was under way. `unkept` hears a write that failed. */
export async function keepTaskPage(store: TaskPageStore, live: () => boolean, runId: string, url: string, unkept: (error: unknown) => void): Promise<void> {
  if (!live()) {
    return;
  }
  await store.put(TASK_PAGE + runId, new TextEncoder().encode(JSON.stringify({ v: 1, url }))).catch(unkept);
  // (the run's end may have come while the put was under way, after its delete: the record goes again)
  if (!live()) {
    await store.delete(TASK_PAGE + runId).catch(() => undefined);
  }
}

/** The address kept for the run; undefined when none was, or it can't be read now. */
export async function keptTaskPage(store: TaskPageStore, runId: string): Promise<string | undefined> {
  try {
    const sealed = await store.get(TASK_PAGE + runId);
    const url = sealed === undefined ? undefined : (JSON.parse(new TextDecoder().decode(sealed)) as { url?: unknown }).url;
    return typeof url === "string" ? url : undefined;
  } catch {
    return undefined;
  }
}

/** The run's page goes, at its end. */
export async function forgetTaskPage(store: TaskPageStore, runId: string): Promise<void> {
  await store.delete(TASK_PAGE + runId).catch(() => undefined);
}

/** At a wake, the page of every run not in `live` goes: one whose end the object never saw (it stopped first) leaves no address behind. */
export async function sweepTaskPages(store: TaskPageStore, live: ReadonlySet<string>): Promise<number> {
  let swept = 0;
  for (const key of store.keys(TASK_PAGE)) {
    if (!live.has(key.slice(TASK_PAGE.length))) {
      await store.delete(key).catch(() => undefined);
      swept += 1;
    }
  }
  return swept;
}

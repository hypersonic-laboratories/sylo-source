/**
 * The task detail: the one screen every task opens, from the Tasks tab, a chat's Background tasks sheet, the Journal, a chat's "started" chip, a
 * search result and a link alike (/task/[id] and /things/[id] both draw this, in the app's one sheet, @/ui/DetailSheet). A task this device has
 * heard of is read from the run book, live (./task.ts); one from before it connected is read from the journal (client protocol, rule 322).
 * The look is ./TaskBody.tsx.
 *
 * Every word of a run (its title, brief and steps) is drawn as plain text: nothing in it is a link, a style or an instruction.
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import { Keyboard, StyleSheet, View } from "react-native";
import { rowOf } from "@/features/chat/browser/live/items";
import { onCompanion, useBrowserTask } from "@/features/chat/browser/live/use-task";
import { vaultOnPhone } from "@/features/chat/browser/live/waiting";
import { openBrowser, openRunBrowser } from "@/features/chat/browser/session";
import { useSessionTurn } from "@/features/chat/browser/use-session-turn";
import { useSideChats } from "@/features/sidechats/store";
import { threadTitle } from "@/features/sidechats/title";
import { runCalm } from "@/features/sylo/journal/calm";
import { readRun } from "@/features/sylo/journal/store";
import { journalReducer, NO_JOURNAL_READ, readOf, readTask } from "@/features/sylo/journal/task-read";
import { type JournalWhy, whyOf } from "@/features/sylo/journal/types";
import { useRunStill } from "@/features/sylo/taskStills";
import { DOES } from "@/features/things/live";
import { stopRun, useRuns } from "@/features/things/run-link";
import { useLanguageUpdates } from "@/i18n/updates";
import { useAgentName } from "@/state/onboarding";
import { Button, DetailSheet, Skeleton, SkeletonText, Text, useSheetClose } from "@/ui";
import { tickEvery } from "./activity";
import { BrowserPreview } from "./BrowserPreview";
import { withBrowserSteps } from "./browser-steps";
import { hasFooter } from "./footer";
import { type TaskActs, TaskBody, TaskFooter } from "./TaskBody";
import { type Task, type TaskStep, taskFromDetail, taskHref, taskIn } from "./task";

type Read = { kind: "loading" } | { kind: "ready"; task: Task } | { kind: "failed"; why: JournalWhy };

/**
 * What the journal says of a task: one this device never heard of, helpers and all, and the whole step list of one it did (a task still going is
 * told to a device by its latest twenty steps only; a finished one is read for what the server kept). Read for `id`, and again when asked or when the
 * task goes from live to over; a read asked again goes on in the background and leaves what was read where it is (./journal/task-read.ts `journalReducer`).
 * A task still going is read for its own steps only: its helpers and parent are already in the run book.
 */
function useJournalTask(id: string | undefined, live: boolean): { read: Read; again: () => void } {
  const [state, dispatch] = useReducer(journalReducer<JournalWhy>, NO_JOURNAL_READ);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!id) return;
    let on = true;
    dispatch({ type: "ask", id });
    (live ? readRun(id).then((detail) => taskFromDetail(detail)) : readTask(id, readRun)).then(
      (task) => on && dispatch({ type: "answer", id, read: { kind: "ready", task } }),
      (error: unknown) => on && dispatch({ type: "answer", id, read: { kind: "failed", why: whyOf(error) } }),
    );
    return () => {
      on = false;
    };
  }, [id, live, round]);
  // an answer for another task than the one on the screen is not this one's
  const read: Read = state.id === id ? state.read : { kind: "loading" };
  return { read, again: () => setRound((n) => n + 1) };
}

/**
 * The steps older than the ones the first read held, read a page at a time as the person asks for them (client protocol, rule 849): the page so far,
 * and whether the server keeps still older ones. Forgotten when the task changes. A page that cannot be read leaves the link to ask again.
 */
function useOlderSteps(id: string | undefined): {
  page: { readonly steps: readonly TaskStep[]; readonly more: boolean } | undefined;
  loading: boolean;
  load: (before: string) => void;
} {
  const [page, setPage] = useState<{ readonly steps: readonly TaskStep[]; readonly more: boolean } | undefined>();
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setPage(undefined);
    setLoading(false);
  }, [id]);
  const load = useCallback(
    (before: string) => {
      if (!id || loading) return;
      setLoading(true);
      readRun(id, before).then(
        (detail) => {
          setPage((had) => ({ steps: [...taskFromDetail(detail).steps, ...(had?.steps ?? [])], more: detail.earlier === true }));
          setLoading(false);
        },
        () => setLoading(false),
      );
    },
    [id, loading],
  );
  return { page, loading, load };
}

/** The task with the older steps read since added before its own, and whether still older ones are kept. */
function withOlder(task: Task | undefined, page: { readonly steps: readonly TaskStep[]; readonly more: boolean } | undefined): Task | undefined {
  if (task === undefined || page === undefined) return task;
  const held = new Set(task.steps.map((s) => s.id));
  const { more: _, ...rest } = task;
  return { ...rest, steps: [...page.steps.filter((s) => !held.has(s.id)), ...task.steps], ...(page.more ? { more: true as const } : null) };
}

/** The id of the oldest step the server told this device of, which the next page of older steps is asked from: not one this device derived itself. */
function oldestKept(task: Task | undefined): string | undefined {
  return task?.steps.find((s) => !s.id.startsWith("browser-"))?.id;
}

/** The clock for "11 min" and "3 min ago". */
function useClock(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** `fallback`: where a link that brought the sheet up alone, with nothing under it, goes when it closes (the Journal, the Tasks list). */
export function TaskDetail({ id, fallback }: { id: string | undefined; fallback: Href }) {
  useLanguageUpdates();
  const book = useRuns((s) => s.book);
  const written = useRuns((s) => s.written);
  const threads = useSideChats((s) => s.threads);
  const chats = useMemo(() => new Map(threads.map((t) => [t.id, threadTitle(t.title)])), [threads]);
  const heard = useMemo(() => (id ? taskIn(book, written, id, chats) : undefined), [book, written, id, chats]);
  // A task still going is told live (a deleted message's words reach it as the same step reworded), with the steps before the latest twenty read from the
  // server; one that ended is read again for its steps, as what it kept is the server's to say: it forgets the words of a message deleted since
  // (rule 790), which this device was never told of.
  const journal = useJournalTask(id, heard?.live === true);
  const read = readOf(heard, journal.read);
  const { leaving, close } = useSheetClose(fallback);
  // opened from the chat with its keyboard up: the sheet is laid out against the window, so the keyboard goes as it comes and never covers its foot
  useEffect(() => {
    Keyboard.dismiss();
  }, []);

  // what a press reaches goes through the chat, once the sheet has made way for it (features/things/run-link.ts)
  const older = useOlderSteps(id);
  const ready = useMemo(() => withOlder(read.kind === "ready" ? read.task : undefined, older.page), [read, older.page]);
  // a browser task: its row in the chat is the live view's address and carries its browser; what this device saw it do are its steps
  const name = useAgentName();
  const row = useSessionTurn(ready?.browser === true ? rowOf(ready.id) : undefined);
  const seen = useBrowserTask(ready?.browser === true ? ready.id : undefined);
  // a browser's web login can't finish a step that waits on the Vault: no Take control for it (client protocol, rule 915)
  const vaultHere = vaultOnPhone(seen, onCompanion());
  const stepped = useMemo(() => (ready === undefined ? undefined : withBrowserSteps(ready, seen)), [ready, seen]);
  // the site its last page was taken on, when that page's own still says one (so the head and the picture never disagree)
  const kept = useRunStill(stepped?.browser === true && !stepped.live ? stepped.id : undefined);
  const lastHost = kept === undefined || kept === "none" || kept.host === "" ? undefined : kept.host;
  // a task that holds a key of its own keeps working while the person is away, until it ends (client protocol, rule 1024)
  const keepsUntil = useRuns((s) => (id === undefined ? undefined : s.held.get(id)));
  const task = useMemo(() => {
    if (stepped === undefined) return undefined;
    // (its line already says whose hold it is: the run names the screen, core/browser/holder.ts)
    const sited = lastHost === undefined || lastHost === stepped.site ? stepped : { ...stepped, site: lastHost };
    return keepsUntil === undefined || !stepped.live ? sited : { ...sited, keepsUntil };
  }, [stepped, lastHost, keepsUntil]);
  const cursor = oldestKept(task);
  const more = task?.more === true && cursor !== undefined ? { loading: older.loading, load: () => older.load(cursor) } : undefined;
  const acts: TaskActs = {
    ...(task?.live ? { stop: () => stopRun(task.id), reply: () => close(() => DOES.reply(task.id)) } : null),
    ...(task?.live && row?.browser !== undefined && !row.browser.closedAt && !vaultHere
      ? { takeover: () => close(() => openBrowser(row.id, { control: true, back: task.id })) }
      : null),
    ...(task?.chat?.listed ? { open: () => close(() => DOES.open(task.chat?.thread ?? null)) } : null),
  };
  // the actions are the sheet's pinned foot, in reach however long the timeline runs; a task with nothing to do has none
  const foot = task !== undefined && hasFooter(task, acts) ? <TaskFooter task={task} acts={acts} /> : undefined;
  return (
    <DetailSheet label={t`Task`} docks avoidKeyboard={false} leaving={leaving} onDismiss={() => close()} maxWidth={420} foot={foot}>
      {/* a helper's row (or "Helping with …") opens that task's own screen, over this one */}
      <Body
        read={read}
        again={journal.again}
        onOpen={(taskId) => router.push(taskHref(taskId))}
        task={task}
        more={more}
        browser={
          task === undefined || (row?.browser === undefined && task.browser !== true) ? undefined : (
            <BrowserPreview
              task={task}
              turn={row}
              name={name}
              leaving={leaving}
              {...(task.live
                ? null
                : {
                    onOpenLast: () =>
                      close(() => (row?.browser === undefined ? openRunBrowser(task.id, { back: task.id }) : openBrowser(row.id, { back: task.id }))),
                  })}
              {...(row?.browser === undefined
                ? null
                : {
                    onWatch: () => close(() => openBrowser(row.id, { back: task.id })),
                    onTake: (switching) => close(() => openBrowser(row.id, { control: switching ? "switch" : true, back: task.id })),
                  })}
            />
          )
        }
      />
    </DetailSheet>
  );
}

function Body({
  read,
  task,
  again,
  onOpen,
  more,
  browser,
}: {
  read: Read;
  task: Task | undefined;
  again: () => void;
  onOpen: (id: string) => void;
  more: { readonly loading: boolean; readonly load: () => void } | undefined;
  browser?: React.ReactNode;
}) {
  useLanguageUpdates();
  const running = read.kind === "ready" && read.task.live;
  const now = useClock(tickEvery(running));
  if (read.kind === "loading") {
    return (
      <View style={styles.body} accessibilityLabel={t`Loading the task`}>
        <Skeleton loading label={t`Loading the task`} bones={<SkeletonText variant="title.2" widths={["60%"]} />}>
          {null}
        </Skeleton>
      </View>
    );
  }
  if (read.kind === "failed") {
    const calm = runCalm(read.why);
    return (
      <View style={styles.body} accessibilityLiveRegion="polite" aria-live="polite">
        <Text variant="title.3" accessibilityRole="header">
          {calm.title}
        </Text>
        <Text variant="subheadline" color="secondary">
          {calm.line}
        </Text>
        {calm.again ? <Button variant="secondary" block={false} label={t`Try again`} onPress={again} /> : null}
      </View>
    );
  }
  return <TaskBody task={task ?? read.task} now={now} onOpen={onOpen} more={more} browser={browser} />;
}

const styles = StyleSheet.create({
  body: { gap: 14 },
});

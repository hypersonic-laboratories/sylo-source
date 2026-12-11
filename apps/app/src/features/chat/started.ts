/**
 * The chat shows no step of your Sylo's work: while it works the typing dots are all there is (./thread-map.ts), and a turn that starts
 * background work leaves one running-task card where the chat stood (./TaskCard.tsx), the task's name and its moving step, which opens the task. Every step is on the
 * task's detail (features/background/TaskBody.tsx). Pure: the run book goes in, rows come out, so the card is tested without a screen.
 *
 *   rows = startedRows(book, thread, unhung)   // the chat's own: the main chat's (null) or one side chat's
 *
 * A helper of a task is no card of its own (it is inside that task's steps); an import has its page in Mepedia. A browser task has a card like any
 * other (its live view is in its detail, never a card in the chat). A card shows the task's name as it stood when it started; its step, ring and mark follow the run, in the one shape and height, so the thread holds still as work goes on.
 *
 * A task that is making an app names it (rule 172, capability `run_app`), and its row then draws the app in place of the card (./AppCard.tsx), so the chat shows the app and not the task.
 *
 * A lab page job names its page on its start (client protocol, rule 172, capability `run_page`), and no message carries that page until the task's result does. Until then its
 * page's card is drawn under the task's card (rule 444): exactly one page card at any moment, on the task's card while no shown message carries the page, on that message once one does.
 *
 * A task that is making a picture (its step says so: rule 58's picture labels) shows the picture's place under its card while the step runs, the dots and the
 * percent (./cards/artifacts/PictureCard.tsx), never an empty page: a page that has no words yet is not drawn for a task that makes a picture, so an older Sylo
 * that still starts a picture as a page job never shows a page being written above it. The finished picture hangs under the task's opener, as any picture
 * a task makes does; a page the task does write is drawn once it has words.
 */
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import type { ThreadItem } from "@/core/chat/thread";
import { kindEmoji } from "../things/emoji";
import type { EndedRun, GoingRun, RunBook } from "../things/runs";
import { makesPicture, makingPictures } from "./cards/artifacts/picture-making";
import { artifactFromRef } from "./cards/artifacts/wire";
import type { AssistantItem } from "./store";

/** The id a task's card row has in the chat. */
const ROW_PREFIX = "started:";

export const startedRowOf = (runId: string): string => `${ROW_PREFIX}${runId}`;

/** The held document `id` that no message shown carries yet, when there is one (`unhungPages`). */
export type Unhung = (id: string) => ArtifactRef | undefined;

/** No page is waiting on a card. */
export const NO_UNHUNG: Unhung = () => undefined;

/**
 * The documents a card may draw (rule 444): the ones this device holds that no message shown carries. A reference with no `seq` is carried by no message; one with a
 * `seq` is carried by that message, so the card lets go of it, unless that message is still held back a beat (`shown` is the chat as drawn, `held` as the connection has it),
 * where the page would otherwise be on no card at all for the beat. After a reload the message is shown, so the page is on it alone.
 */
export function unhungPages(documents: readonly ArtifactRef[], shown: readonly ThreadItem[], held: readonly ThreadItem[]): Unhung {
  const carriedBy = (items: readonly ThreadItem[]) => new Set(items.flatMap((it) => (it.kind === "sylo" ? (it.artifacts ?? []).map((ref) => ref.id) : [])));
  const drawn = carriedBy(shown);
  const waiting = carriedBy(held);
  const found = new Map(documents.filter((ref) => !drawn.has(ref.id) && (ref.seq === undefined || waiting.has(ref.id))).map((ref) => [ref.id, ref]));
  return (id) => found.get(id);
}

/** The cards of the tasks started in `thread` (null: the main chat), oldest first, each with its page's card while no message shown carries it. */
export function startedRows(book: RunBook, thread: string | null, unhung: Unhung = NO_UNHUNG): AssistantItem[] {
  const going = new Set<GoingRun | EndedRun>(book.going);
  return [...book.ended, ...book.going]
    .filter((run) => run.thread === thread && run.parent === undefined && run.kind !== "import")
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((run) => {
      const steps = run.steps ?? [];
      const picturing = makesPicture(steps);
      const ref = run.page === undefined ? undefined : unhung(run.page);
      // a page with no words is no document yet (an older server made it at start; a picture task's is no page anyone asked for): nothing to draw until it has words
      const page = ref !== undefined && ref.state === "writing" && ref.excerpt.trim() === "" ? undefined : ref;
      // while the picture is made, its place; a run that has ended makes nothing more
      const making = picturing && going.has(run) ? makingPictures(steps, true) : [];
      const artifacts = [...(page === undefined ? [] : [{ artifact: artifactFromRef(page), at: Date.parse(page.at) }]), ...making];
      return {
        kind: "assistant" as const,
        id: startedRowOf(run.runId),
        trigger: "message",
        startedAt: run.startedAt,
        firstEventAt: run.startedAt,
        steps: [],
        text: "",
        textAt: run.startedAt,
        textDone: true,
        phase: "done",
        completedAt: run.startedAt,
        workedMs: null,
        started: { runId: run.runId, title: run.title, emoji: run.emoji ?? kindEmoji(run.kind), ...(run.app === undefined ? null : { app: run.app }) },
        ...(artifacts.length === 0 ? null : { artifacts }),
      };
    });
}

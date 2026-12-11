// Binds ./vault-step to what the app holds: the level the autonomy source reads, whether this is a browser's web login, which runs have a payment waiting on the
// phone (a companion's `pay_waiting`, rule 747), which runs your Sylo says no device can answer (`holder`, capability `vault_holder`), what the devices said of each request (`hold`, capability `signin_hold`) and the clock. Called by the
// session bridge for the session's chat, beside the autonomy link; apart from vault-step so that module needs no session, no store and no screen.
//
// It also tells the run book's screens (the Tasks button and its sheet, Things, the journal) when a Vault step is quiet, through `waitsOnPerson`
// (core/browser/tasks.ts), and makes them read the book again when that changes.
import type { ChatStore } from "@/core/chat/store";
import { useRuns } from "@/features/things/run-link";
import { useSession } from "@/session/session";
import { placeOfTask } from "../../../../core/browser/names";
import { quietWaitOf, setQuietWait } from "../../../../core/browser/tasks";
import { liveBrowser } from "../../browser/live/live";
import { onCompanion } from "../../browser/live/use-task";
import { bindVaultSource, onVaultChange, quietWaitText } from "./vault-step";

/** Whether a payment request of `run` waits on the phone, as `chat` has heard it. */
export function payWaitingOn(chat: Pick<ChatStore, "payWaits">, run: string): boolean {
  for (const wait of chat.payWaits.values()) {
    if (wait.runId === run) return true;
  }
  return false;
}

/** A task whose line may be the step's own words: one that waits. */
const waits = (run: { readonly state: string }): boolean => run.state === "waiting";

/** What the Vault step says of each task that waits, in one string: the book's readers draw again only when it differs. Empty when none waits. */
function quietLines(book: { readonly going: readonly { readonly runId: string; readonly state: string }[] }): string {
  let lines = "";
  for (const run of book.going) {
    if (waits(run)) lines += `${run.runId}\u0000${quietWaitOf(run) ?? ""}\u0001`;
  }
  return lines;
}

/** Returns the unbind. */
export function bindVault(
  chat: Pick<ChatStore, "payWaits" | "onPayWaits" | "noHolder" | "onRuns"> & Partial<Pick<ChatStore, "holdOf" | "codeAskOf">>,
): () => void {
  bindVaultSource({
    companion: onCompanion,
    now: () => Date.now(),
    payWaiting: (run) => payWaitingOn(chat, run),
    noHolder: (run) => chat.noHolder(run),
    hold: (run) => chat.holdOf?.(run),
    codeAsk: (run) => chat.codeAskOf?.(run),
    onChange: (listener) => {
      const offPays = chat.onPayWaits(listener);
      // a run's update can say a device came or went (`holder`): every reader of the step draws again
      const offRuns = chat.onRuns((event) => {
        if (event.kind === "run_update") listener();
      });
      return () => {
        offPays();
        offRuns();
      };
    },
  });
  setQuietWait((runId) => {
    const task = liveBrowser()?.tasks.get(runId);
    const hostId = task?.hostId;
    return quietWaitText(task, {
      own: placeOfTask(task ?? {}) === "chrome",
      label: hostId === undefined ? undefined : useSession.getState().sealedView?.computer(hostId)?.label,
    });
  });
  // the run book's readers are memoised on the book: a new book object makes them read it again when a quiet step ends or the level moves.
  // Only a task that waits has a line the step words (features/background/task.ts `nowOf`), and only a line that reads otherwise than the book's
  // readers last drew it is worth a new book: the step is told of every task's every update and of each time the connection publishes its level, and
  // a new book for each drew the transcript's task cards, the Tasks button and the apps list again with nothing of theirs moved
  let drawn = quietLines(useRuns.getState().book);
  const offDrawn = useRuns.subscribe((state, before) => {
    if (state.book !== before.book) drawn = quietLines(state.book);
  });
  const offStep = onVaultChange(() => {
    const { book } = useRuns.getState();
    const now = quietLines(book);
    if (now === drawn) return;
    drawn = now;
    useRuns.setState({ book: { ...book } });
  });
  const offBook = () => {
    offDrawn();
    offStep();
  };
  return () => {
    offBook();
    setQuietWait(undefined);
    bindVaultSource(undefined);
  };
}

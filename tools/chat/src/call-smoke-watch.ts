// Following one smoke call from the brief to a final state, as the lab device sees its card: proposed, approved on the person's phone (which
// may take as long as they take: the card stays open a day), then placed and ended. Each stage has its own wait, and when the smoke stops
// watching it says why: a wait ran out, the connection was down, or it closed. Nothing here approves, declines or ends a call.
import type { CallFrame } from "@sylo/protocol/client/call";
import { duration, FINAL_STATES, type StoppedWatching, type WatchStage } from "./call-smoke.ts";
import { type LabClient, LabFailure, LabTimeout } from "./lab-client.ts";
import { SignInError } from "./sign-in.ts";

/** How long each stage is watched, and how often the smoke says it is still waiting for the person's approval. */
export interface WatchTimes {
  /** From the brief to the call's card. */
  readonly proposeMs: number;
  /** From the card to the person's answer on it. */
  readonly approveMs: number;
  /** From the answer (or a card placed under the envelope) to a final state: ringing, the call's 15 minutes at most, and its end. */
  readonly callMs: number;
  readonly remindMs: number;
}

export const WATCH_TIMES: WatchTimes = Object.freeze({ proposeMs: 4 * 60_000, approveMs: 60 * 60_000, callMs: 25 * 60_000, remindMs: 5 * 60_000 });

/** What the smoke saw of the call: its last frame, and why it stopped watching when that frame isn't final. */
export interface Watched {
  readonly call?: CallFrame;
  readonly stopped?: StoppedWatching;
}

/** The call your Sylo proposed for this smoke call: the first to that number opened since the brief went. */
export function proposed(client: Pick<LabClient, "session">, to: string, since: number): CallFrame | undefined {
  return [...client.session.calls.values()].map((held) => held.call).find((call) => call.number === to && call.opened >= since - 5000);
}

/** Follows the call proposed to `to` since `since` until it reaches a final state, or says why it stopped watching. */
export async function watchCall(
  client: LabClient,
  input: { readonly to: string; readonly since: number; readonly say: (line: string) => void; readonly times?: WatchTimes },
): Promise<Watched> {
  const { to, since, say } = input;
  const times = input.times ?? WATCH_TIMES;
  let stage: WatchStage = "propose";
  let stageAt = Date.now();
  let callId: string | undefined;
  const current = (): CallFrame | undefined => (callId === undefined ? proposed(client, to, since) : client.session.calls.get(callId)?.call);
  const enter = (next: WatchStage): void => {
    stage = next;
    stageAt = Date.now();
  };
  try {
    const card = await client.until("your Sylo to propose the call", () => proposed(client, to, since), times.proposeMs);
    callId = card.callId;
    if (card.state === "approving") {
      enter("approve");
      say("  approve it on your phone (the call card in the thread)");
      const reminder = setInterval(
        () => say(`  still waiting for your approval: ${duration(Date.now() - stageAt)} so far, of the ${duration(times.approveMs)} the smoke waits`),
        times.remindMs,
      );
      try {
        await client.until(
          "your approval of the call",
          () => {
            const call = current();
            return call === undefined || call.state === "approving" ? undefined : call;
          },
          times.approveMs,
        );
      } finally {
        clearInterval(reminder);
      }
    }
    enter("call");
    const placed = current();
    if (placed !== undefined && !FINAL_STATES.has(placed.state)) {
      say(`  placed (${placed.placed ?? "approval"}): following it to its end`);
    }
    const call = await client.until(
      "the call to end",
      () => {
        const seen = current();
        return seen !== undefined && FINAL_STATES.has(seen.state) ? seen : undefined;
      },
      times.callMs,
    );
    return { call };
  } catch (error) {
    if (!(error instanceof LabFailure || error instanceof SignInError)) {
      throw error;
    }
    const call = current();
    return { ...(call === undefined ? {} : { call }), stopped: stoppedOf(error, stage, Date.now() - stageAt, client.offlineSince) };
  }
}

function stoppedOf(error: LabFailure | SignInError, stage: WatchStage, afterMs: number, offlineSince: number | undefined): StoppedWatching {
  if (!(error instanceof LabTimeout)) {
    return { stage, why: "closed", afterMs, detail: error.message };
  }
  return offlineSince === undefined ? { stage, why: "timeout", afterMs } : { stage, why: "offline", afterMs, offlineMs: Date.now() - offlineSince };
}

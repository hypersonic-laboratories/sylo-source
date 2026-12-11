// The Mac as the real one behaves toward a send, for the tests of what the edge does when a call's connection goes (client protocol rules 80 and 81): calls one at a time in
// the order they arrive (`hands/queue.rs`), and a key record that lets one write run per key and answers a check, or a second ask, from what the first left
// (`said_keys.rs`): no record is "not sent", a write in progress is waited for (it is ahead in the line), a written one is done. The call a test names as its target can be
// answered, answered late, or lost with the connection, its words written or not. Test support only: it wraps a rig's `FakeCodeHost`.
import type { HostCallFrame, HostFrame, HostResultFrame } from "@sylo/protocol/client/frames";
import { HOST, type Rig } from "./test-remote.ts";

type Answered = { readonly result: HostResultFrame; readonly reports: HostFrame[] };

export interface KeyMacOptions {
  /** The ops of the call whose fate the test sets: the first one that is not a check. */
  readonly target: readonly string[];
  /**
   * `answer`: answered at once. `slow`: executed after `slowMs`, then answered. `lost_written` and `lost_unwritten`: the connection drops with the call out, so its answer
   * never comes back, the call having been carried out first or not at all.
   */
  readonly fate: "answer" | "slow" | "lost_written" | "lost_unwritten";
  readonly slowMs?: number;
  /** Holds the first call of an op in the Mac's line for `ms`, so a call made after it waits its turn. */
  readonly hold?: { readonly op: string; readonly ms: number };
}

const isWords = (op: string): boolean => op === "code_session_type" || op === "code_send";
const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const never = (): Promise<never> => new Promise<never>(() => undefined);

export function keyMac(r: Rig, options: KeyMacOptions) {
  const real = r.fake.receive.bind(r.fake);
  const record = new Map<string, "writing" | "written">();
  /** What reached the Mac, in the order it arrived: `write` and `check` for the words ops, the op otherwise. */
  const arrived: string[] = [];
  /** What the Mac carried out, in order. */
  const events: string[] = [];
  const state: { arrivedAt: number | undefined; late: HostResultFrame | undefined } = { arrivedAt: undefined, late: undefined };
  let tail: Promise<unknown> = Promise.resolve();
  let fated = false;
  let held = false;

  const words = async (call: HostCallFrame): Promise<Answered> => {
    const key = String(call.args.key);
    const known = record.get(key);
    const asking = call.args.check === true || known !== undefined;
    if (asking) {
      events.push(`check:${known ?? "none"}`);
      if (known === "written") {
        return { result: { type: "host_result", callId: call.callId, outcome: "done", text: "Sent.\n", grant: "policy" }, reports: [] };
      }
      return { result: { type: "host_result", callId: call.callId, outcome: "refused", code: "not_found", detail: "not_sent" }, reports: [] };
    }
    record.set(key, "writing");
    events.push("write:start");
    const out = await real(call);
    if (out.result.outcome === "done") {
      record.set(key, "written");
      events.push("write:end");
    } else {
      // a refusal lets the key go, so the same words can be asked again under it
      record.delete(key);
      events.push("write:refused");
    }
    return out;
  };

  const execute = async (call: HostCallFrame): Promise<Answered> => {
    if (isWords(call.op) && typeof call.args.key === "string") {
      return words(call);
    }
    return real(call);
  };

  const label = (call: HostCallFrame): string => {
    if (!isWords(call.op)) {
      return call.op;
    }
    return call.args.check === true ? "check" : "write";
  };

  const queued = (call: HostCallFrame, before?: () => Promise<void>): Promise<Answered> => {
    const run = tail.then(async () => {
      await before?.();
      return execute(call);
    });
    tail = run.catch(() => undefined);
    return run;
  };

  r.fake.receive = (call: HostCallFrame): Promise<Answered> => {
    arrived.push(label(call));
    if (!fated && options.target.includes(call.op) && call.args.check !== true) {
      fated = true;
      state.arrivedAt = Date.now();
      if (options.fate === "lost_unwritten") {
        return never();
      }
      if (options.fate === "lost_written") {
        return queued(call).then((out) => {
          state.late = out.result;
          return never();
        });
      }
      if (options.fate === "slow") {
        return queued(call, () => later(options.slowMs ?? 20_000));
      }
    }
    if (options.hold !== undefined && !held && call.op === options.hold.op) {
      held = true;
      return queued(call, () => later(options.hold?.ms ?? 0));
    }
    return queued(call);
  };

  return {
    arrived,
    events,
    state,
    /** The result of a call the Mac carried out whose answer was lost, sent now: the Mac sends it again after a later hello (rule 81). */
    deliverLate: (): void => {
      if (state.late === undefined) {
        throw new Error("the Mac has no lost result to send again");
      }
      r.hosts.result(HOST, state.late);
    },
    /** The Mac restarted: its queue is empty and what it kept in memory by call id is gone; its key record, on disk, stays. */
    restart: (): void => {
      tail = Promise.resolve();
      r.fake.restart();
    },
  };
}

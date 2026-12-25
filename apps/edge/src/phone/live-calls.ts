// What the call's recording and listen-in need of the calls desk in the person's Sylo, and what they tell it: the seam between this lane's
// `PhoneCall` side and the desk that places and runs calls. The desk sets itself as your Sylo's `LiveCalls` once it exists; until then
// nobody can listen in, and what the call's object reports goes nowhere but the log.

import type { PhoneCallEvent } from "@sylo/call/contract";
import type { PartPlace } from "./recordings.ts";

/** A call as the calls desk knows it: whether it is up or on its way, and whether it keeps audio. */
export interface ListenableCall {
  readonly up: boolean;
  readonly records: boolean;
}

/** The call's object's news about its recording: a part began (after a gap) or ended, or the stream was lost for good. */
export type RecordingEvent = Exclude<PhoneCallEvent, { readonly type: "listen_feed" }>;

export interface LiveCalls {
  /** One of the person's calls by id, or undefined for none of theirs. */
  call(callId: string): ListenableCall | undefined;
  /** What the call's object reported: the desk names a gap in the transcript, and a stream lost for good in the call's state. */
  recording(event: RecordingEvent): Promise<void>;
  /** Whether a kept call's record can be read now and names the part, so a cut of it can take its place there. */
  partNamed(callId: string, part: string): boolean;
  /** A kept call's part was cut into shorter ones, which its record now names in its place: false when no record names it, or none can be read. */
  partCut(callId: string, part: string, into: readonly PartPlace[]): boolean;
}

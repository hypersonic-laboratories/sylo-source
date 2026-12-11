/**
 * What carries the person's marks between their devices (client protocol, rules 1079 and 1080; capability `remote_marks`). The marks stay local first (./marks.ts):
 * this listens to the changes the person makes there and sends each to their Sylo, and takes the set their Sylo tells over what this device kept for the sessions it names.
 *
 *   - Nothing is sent on a connection that does not speak `remote_marks` (the chat says so): an older Sylo would refuse the frame. A change made then stays local; the
 *     marks it left are sent once the connection speaks it, the first time a set arrives. (Taking a mark away while not connected is not remembered.)
 *   - A set arriving replaces the local mark of each session it names (a mark with nothing in it takes it away). A key the person changed here in the last few
 *     seconds is left alone: its change is on its way and the next set carries it.
 *   - The first set a connection brings is also when the marks this device keeps that the set does not name are sent, once.
 *   - A mark names the computer (`hostId`): it is taken from the sessions Remote lists. A change to a session that is not listed (it left the computer's list) waits for it.
 */
import { type RemoteMarkFrame, type RemoteMarksFrame, remoteMarkFrameSchema } from "@sylo/protocol/client/frames";

import type { RemoteEvent } from "@/core/chat/store";

import { applyMarks, type Mark, onMarkChanged, useMarks } from "./marks";

/** The part of the chat the sync reads and drives; the real `ChatStore` is one. */
export interface MarksChat {
  /** The connection speaks `remote_marks` (the welcome settled it). */
  readonly takesRemoteMarks: boolean;
  /** The set this connection brought last, for a sync that starts after it came (the events are not replayed). Absent on a chat that does not say. */
  readonly remoteMarks?: RemoteMarksFrame | undefined;
  remoteMark(frame: RemoteMarkFrame): boolean;
  onRemote(listener: (event: RemoteEvent) => void): () => void;
  subscribe(listener: () => void): () => void;
}

/** How long a key the person changed here is left to its own change (ms): the time for the Sylo to take it and tell the set. */
export const OWN_CHANGE_MS = 5_000;

/** The change from `before` to `after` as a frame, or none when nothing a frame carries changed. */
export function changeFrame(hostId: string, key: string, before: Mark | undefined, after: Mark | undefined): RemoteMarkFrame | undefined {
  const named = after?.name !== before?.name;
  const archived = (after?.archived !== undefined) !== (before?.archived !== undefined);
  const deleted = after?.deleted !== undefined && before?.deleted === undefined;
  return frameOf(hostId, key, {
    ...(named ? { name: after?.name ?? null } : {}),
    ...(archived ? { archived: after?.archived !== undefined } : {}),
    ...(deleted ? { deleted: true as const } : {}),
  });
}

/** What the Sylo does not show of `mark`, as a frame: its name, that it is archived, that it is deleted. */
export function holdingFrame(hostId: string, key: string, mark: Mark): RemoteMarkFrame | undefined {
  return frameOf(hostId, key, {
    ...(mark.name === undefined ? {} : { name: mark.name }),
    ...(mark.archived === undefined ? {} : { archived: true }),
    ...(mark.deleted === undefined ? {} : { deleted: true as const }),
  });
}

/** The frame the protocol takes: a name it would refuse (a control character) goes without it, and a frame with nothing left is none. */
function frameOf(hostId: string, key: string, members: Omit<RemoteMarkFrame, "type" | "hostId" | "key">): RemoteMarkFrame | undefined {
  const whole = { type: "remote_mark" as const, hostId, key, ...members };
  if (remoteMarkFrameSchema.safeParse(whole).success) return whole;
  const { name: _name, ...rest } = members;
  if (rest.archived === undefined && rest.deleted === undefined) return undefined;
  const bare = { type: "remote_mark" as const, hostId, key, ...rest };
  return remoteMarkFrameSchema.safeParse(bare).success ? bare : undefined;
}

type SetMark = Extract<Extract<RemoteEvent, { kind: "remote" }>["frame"], { type: "remote_marks" }>["marks"][number];

/** A mark of the set as this device keeps one; none when it holds nothing. */
function kept(mark: SetMark): Mark | undefined {
  if (mark.name === undefined && mark.archived === undefined && mark.deleted === undefined) return undefined;
  return {
    ...(mark.name === undefined ? {} : { name: mark.name }),
    ...(mark.archived === undefined ? {} : { archived: mark.archived }),
    ...(mark.deleted === undefined ? {} : { deleted: mark.deleted }),
    at: mark.at,
  };
}

export interface MarksSync {
  stop(): void;
  /** Sends what waited for a session to be listed: call it when the list changes. */
  flush(): void;
}

/**
 * Starts the sync on `chat`. `hostOf` names the computer a session key is on, or none when it is not listed. `now` is for tests.
 */
export function syncMarks(chat: MarksChat, hostOf: (key: string) => string | undefined, now: () => number = Date.now): MarksSync {
  /** The keys changed here, and when. */
  const own = new Map<string, number>();
  /** The keys changed here that no computer is known for yet. */
  const waiting = new Set<string>();
  let fresh = true;
  let speaking = chat.takesRemoteMarks;

  const send = (frame: RemoteMarkFrame | undefined): void => {
    if (frame !== undefined) chat.remoteMark(frame);
  };
  const sendWaiting = (): void => {
    if (!chat.takesRemoteMarks) return;
    for (const key of [...waiting]) {
      const hostId = hostOf(key);
      if (hostId === undefined) continue;
      waiting.delete(key);
      const mark = useMarks.getState().marks[key];
      send(mark === undefined ? frameOf(hostId, key, { name: null, archived: false }) : holdingFrame(hostId, key, mark));
    }
  };

  const offChanges = onMarkChanged((key, before, after) => {
    own.set(key, now());
    if (!chat.takesRemoteMarks) return;
    const hostId = hostOf(key);
    if (hostId === undefined) {
      waiting.add(key);
      return;
    }
    send(changeFrame(hostId, key, before, after));
  });

  const hear = (marksFrame: RemoteMarksFrame): void => {
    const at = now();
    const named = new Set<string>();
    const incoming: Record<string, Mark | undefined> = {};
    for (const mark of marksFrame.marks) {
      // a mark that holds only what was read (./readSync.ts) says nothing of a name, an archive or a delete: it must not clear what this device holds for the key
      if (mark.name === undefined && mark.archived === undefined && mark.deleted === undefined && mark.read !== undefined) continue;
      named.add(mark.key);
      waiting.delete(mark.key);
      const mine = own.get(mark.key);
      if (mine !== undefined && at - mine < OWN_CHANGE_MS) continue;
      incoming[mark.key] = kept(mark);
    }
    applyMarks(incoming);
    if (fresh) {
      fresh = false;
      for (const [key, mark] of Object.entries(useMarks.getState().marks)) {
        if (named.has(key)) continue;
        const hostId = hostOf(key);
        if (hostId === undefined) {
          waiting.add(key);
          continue;
        }
        send(holdingFrame(hostId, key, mark));
      }
    }
    sendWaiting();
  };

  const offEvents = chat.onRemote((event) => {
    if (event.kind !== "remote" || event.frame.type !== "remote_marks" || !chat.takesRemoteMarks) return;
    hear(event.frame);
  });
  // the set that came before this sync started (Remote opened after the connection synced): the events are not replayed
  const held = chat.takesRemoteMarks ? chat.remoteMarks : undefined;
  if (held !== undefined) hear(held);

  // a connection that stopped speaking the capability is a new one when it speaks again: its first set is a first contact
  const offChat = chat.subscribe(() => {
    const now = chat.takesRemoteMarks;
    if (!now) fresh = true;
    if (now && !speaking) fresh = true;
    speaking = now;
    sendWaiting();
  });

  return {
    stop: () => {
      offChanges();
      offEvents();
      offChat();
    },
    flush: sendWaiting,
  };
}

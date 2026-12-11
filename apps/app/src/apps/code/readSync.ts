/**
 * What carries the person's read state between their devices (capability `remote_read`, on the marks of ./marksSync.ts): a session read up to a time on one device is read up to
 * it on every other, so a dot cleared on the phone is cleared on the desktop. Read only ever goes up, here and at the Sylo, so a device that was behind never unreads a session.
 *
 *   - A stamp this device makes (./readState.ts) is sent as `read` with the session's computer, when the connection speaks `remote_read` and the session is listed.
 *   - The set a connection brings is taken into this device's stamps; it is never sent back.
 *   - The first set a connection brings is also when the stamps this device holds that the set does not hold are sent, once.
 */
import type { RemoteMarkFrame, RemoteMarksFrame } from "@sylo/protocol/client/frames";

import type { MarksChat } from "./marksSync";
import { useReadState } from "./readState";

export interface ReadChat extends MarksChat {
  /** The connection speaks `remote_read` (the welcome settled it). */
  readonly takesRemoteRead: boolean;
}

export interface ReadSync {
  stop(): void;
  /** Sends the stamps that waited for a session to be listed: call it when the list changes. */
  flush(): void;
}

export function syncRead(chat: ReadChat, hostOf: (key: string) => string | undefined): ReadSync {
  /** What the Sylo holds or was sent, by key: nothing at or below it is sent again. */
  const told = new Map<string, number>();
  let fresh = true;
  let speaking = chat.takesRemoteRead;

  const sendOne = (key: string, at: number): void => {
    if ((told.get(key) ?? 0) >= at || !chat.takesRemoteRead) return;
    const hostId = hostOf(key);
    if (hostId === undefined) return;
    const frame: RemoteMarkFrame = { type: "remote_mark", hostId, key, read: at };
    if (chat.remoteMark(frame)) told.set(key, at);
  };
  const sendAll = (): void => {
    for (const [key, at] of Object.entries(useReadState.getState().read)) sendOne(key, at);
  };

  const hear = (frame: RemoteMarksFrame): void => {
    for (const mark of frame.marks) {
      if (mark.read === undefined) continue;
      told.set(mark.key, Math.max(told.get(mark.key) ?? 0, mark.read));
      useReadState.getState().markRead(mark.key, mark.read);
    }
    if (fresh) {
      fresh = false;
      sendAll();
    }
  };

  const offStamps = useReadState.subscribe((state, before) => {
    if (state.read === before.read) return;
    for (const [key, at] of Object.entries(state.read)) if (at !== before.read[key]) sendOne(key, at);
  });
  const offEvents = chat.onRemote((event) => {
    if (event.kind !== "remote" || event.frame.type !== "remote_marks" || !chat.takesRemoteRead) return;
    hear(event.frame);
  });
  // the set that came before this sync started: the events are not replayed
  const held = chat.takesRemoteRead ? chat.remoteMarks : undefined;
  if (held !== undefined) hear(held);
  // a connection that stopped speaking the capability is a new one when it speaks again: its first set is a first contact
  const offChat = chat.subscribe(() => {
    const now = chat.takesRemoteRead;
    if (!now || !speaking) fresh = true;
    speaking = now;
  });

  return {
    stop: () => {
      offStamps();
      offEvents();
      offChat();
    },
    flush: sendAll,
  };
}
